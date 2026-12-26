//! Library commands (ARCHITECTURE.md section 6).

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;

use serde_json::{json, Value};
use tauri::ipc::Channel;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;

use crate::error::{CmdResult, CommandError};
use crate::library::{self, FolderEntry, SearchEvent};
use crate::state::AppState;
use crate::{files, trash, watch, windows};

#[tauri::command]
pub fn list_library(state: State<'_, AppState>) -> CmdResult<FolderEntry> {
    let root = state.library();
    fs::create_dir_all(&root)?;
    library::list(&root.canonicalize()?)
}

/// Streams hits over `on_event`. Starting a new search stops the last one.
#[tauri::command]
pub fn search_library(
    app: AppHandle,
    query: String,
    on_event: Channel<SearchEvent>,
) -> CmdResult<()> {
    let state = app.state::<AppState>();
    let generation = state.search_generation.fetch_add(1, Ordering::SeqCst) + 1;
    let root = state.library().canonicalize()?;
    let app = app.clone();
    std::thread::spawn(move || {
        let state = app.state::<AppState>();
        library::search(
            &root,
            &query,
            &|| state.search_generation.load(Ordering::SeqCst) != generation,
            &mut |e| {
                let _ = on_event.send(e);
            },
        );
    });
    Ok(())
}

#[tauri::command]
pub fn import_files(
    state: State<'_, AppState>,
    paths: Vec<String>,
    folder: String,
) -> CmdResult<Vec<String>> {
    let folder = state.inside(&folder)?;
    let paths: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
    Ok(library::import(&paths, &folder)?
        .into_iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect())
}

/// Shows the Import panel and returns the files the writer picked.
#[tauri::command]
pub async fn choose_import_files(app: AppHandle) -> CmdResult<Vec<String>> {
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("Import into Still")
            .add_filter("Text", &files::DOCUMENT_EXTENSIONS)
            .blocking_pick_files()
    })
    .await
    .map_err(|e| CommandError::Io(e.to_string()))?;
    Ok(picked
        .unwrap_or_default()
        .into_iter()
        .filter_map(|p| p.into_path().ok())
        .map(|p| p.to_string_lossy().into_owned())
        .collect())
}

/// Shows a folder panel, for choosing where the library goes.
#[tauri::command]
pub async fn choose_folder(app: AppHandle, title: String) -> CmdResult<Option<String>> {
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title(title)
            .set_can_create_directories(true)
            .blocking_pick_folder()
    })
    .await
    .map_err(|e| CommandError::Io(e.to_string()))?;
    Ok(picked
        .and_then(|p| p.into_path().ok())
        .map(|p| p.to_string_lossy().into_owned()))
}

#[tauri::command]
pub fn create_folder(
    state: State<'_, AppState>,
    parent: String,
    name: String,
) -> CmdResult<String> {
    let parent = state.inside(&parent)?;
    Ok(library::create_folder(&parent, &name)?
        .to_string_lossy()
        .into_owned())
}

/// Renames a folder in place. Open tabs, each window's folder for new
/// documents and the feedback of documents inside follow it.
#[tauri::command]
pub fn rename_folder(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    name: String,
) -> CmdResult<String> {
    let from = state.inside(&path)?;
    if !from.is_dir() || from == state.library().canonicalize()? {
        return Err(CommandError::Invalid(
            "Only folders inside the library can be renamed.".into(),
        ));
    }
    let to = library::rename_folder(&state.feedback_dir(), &from, &name)?;
    if to != from {
        super::files::moved(&app, &state, &from, Some(&to));
    }
    Ok(to.to_string_lossy().into_owned())
}

/// Moves a folder into another folder of the library, keeping its name.
/// Open tabs, each window's folder for new documents, and the feedback and
/// AI setting of every page inside follow it.
#[tauri::command]
pub fn move_folder(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    folder: String,
) -> CmdResult<String> {
    let from = state.inside(&path)?;
    let folder = state.inside(&folder)?;
    if !from.is_dir() || from == state.library().canonicalize()? || !folder.is_dir() {
        return Err(CommandError::Invalid(
            "Only folders inside the library can be moved, and only into a folder.".into(),
        ));
    }
    let to = library::move_folder(&state.feedback_dir(), &from, &folder)?;
    if to != from {
        super::files::moved(&app, &state, &from, Some(&to));
    }
    Ok(to.to_string_lossy().into_owned())
}

/// Shows a file or folder in Finder. Linux has no common way to select a
/// file in the file manager, so it opens the folder that holds the file,
/// or the folder itself.
#[tauri::command]
pub fn reveal_in_finder(state: State<'_, AppState>, path: String) -> CmdResult<()> {
    let path = state.inside(&path)?;
    let mut open = super::links::system_open();
    if cfg!(target_os = "macos") {
        open.arg("-R").arg(&path);
    } else if path.is_dir() {
        open.arg(&path);
    } else {
        open.arg(path.parent().unwrap_or(&path));
    }
    open.spawn()?;
    Ok(())
}

/// Files dropped on the Dock icon: a file already in the library opens
/// as it is; any other document is copied into the folder of the window
/// the writer used last (or the library's top level) and the copy opens.
///
/// A drop that launches Still arrives before setup has run; those paths
/// wait in `LAUNCH_DROPS` until `open_launch_drops`.
pub fn open_dropped(app: &AppHandle, paths: Vec<PathBuf>) {
    let Some(state) = app.try_state::<AppState>() else {
        LAUNCH_DROPS.lock().unwrap().extend(paths);
        return;
    };
    let folder = windows::focused_document_window(app)
        .and_then(|l| state.windows.lock().unwrap().get(&l)?.folder.clone())
        .and_then(|f| state.inside(&f).ok())
        .unwrap_or_else(|| state.library());
    let (mine, outside): (Vec<PathBuf>, Vec<PathBuf>) = paths
        .into_iter()
        .filter(|p| files::is_document(p))
        .partition(|p| state.inside(&p.to_string_lossy()).is_ok());
    let copies = library::import(&outside, &folder).unwrap_or_else(|e| {
        eprintln!("Still: couldn't import dropped files: {e}");
        Vec::new()
    });
    for path in mine.into_iter().chain(copies) {
        if let Err(e) = windows::open_document_window(app, &path) {
            eprintln!("Still: couldn't open {}: {e}", path.display());
        }
    }
}

static LAUNCH_DROPS: std::sync::Mutex<Vec<PathBuf>> = std::sync::Mutex::new(Vec::new());

/// Files named on the command line at launch, as file managers pass them
/// on Linux; they open like files dropped on the Dock at launch.
#[cfg(target_os = "linux")]
pub fn queue_launch_drops(paths: Vec<PathBuf>) {
    LAUNCH_DROPS.lock().unwrap().extend(paths);
}

/// Opens files dropped on the Dock icon before setup finished. Returns
/// false when there were none.
pub fn open_launch_drops(app: &AppHandle) -> bool {
    let paths = std::mem::take(&mut *LAUNCH_DROPS.lock().unwrap());
    if paths.is_empty() {
        return false;
    }
    open_dropped(app, paths);
    true
}

/// Lets the webview load images from the library folder.
pub fn allow_assets(app: &AppHandle, root: &Path) {
    if let Err(e) = app.asset_protocol_scope().allow_directory(root, true) {
        eprintln!("Still: couldn't allow images from the library: {e}");
    }
}

/// Moves the library: copies it to `path`, checks the copy, points Still
/// at it, then moves the old folder to the Trash. Feedback files and open
/// windows follow their documents.
#[tauri::command]
pub async fn set_library_folder(app: AppHandle, path: String) -> CmdResult<Value> {
    let new = PathBuf::from(&path);
    if !new.is_absolute() {
        return Err(CommandError::Invalid("Choose a folder.".into()));
    }
    let app2 = app.clone();
    tauri::async_runtime::spawn_blocking(move || move_library(&app2, &new))
        .await
        .map_err(|e| CommandError::Io(e.to_string()))?
}

fn move_library(app: &AppHandle, new: &Path) -> CmdResult<Value> {
    let state = app.state::<AppState>();
    let old = state.library().canonicalize()?;
    library::copy_library(&old, new)?;
    let new = new.canonicalize()?;
    let settings = state.settings.apply(&json!({
        "library": { "folder": new.to_string_lossy() }
    }))?;

    // Feedback files, pages' AI settings and windows follow their documents.
    let _ = state
        .ai_off
        .moved(&old.to_string_lossy(), &new.to_string_lossy());
    let _ = state
        .practice
        .moved(&old.to_string_lossy(), &new.to_string_lossy());
    let feedback_dir = state.feedback_dir();
    if let Ok(entries) = fs::read_dir(&feedback_dir) {
        for entry in entries.flatten() {
            let Ok(text) = fs::read_to_string(entry.path()) else {
                continue;
            };
            let value: Value = serde_json::from_str(&text).unwrap_or_default();
            let Some(doc) = value["path"].as_str().map(PathBuf::from) else {
                continue;
            };
            if let Ok(rel) = doc.strip_prefix(&old) {
                let _ = files::move_feedback(&feedback_dir, &doc, &new.join(rel));
            }
        }
    }
    let open: Vec<String> = state
        .windows
        .lock()
        .unwrap()
        .values()
        .flat_map(|d| d.tabs.iter().filter_map(|t| t.path.clone()))
        .collect();
    for path in open {
        if let Ok(rel) = Path::new(&path).strip_prefix(&old) {
            let to = new.join(rel);
            state.repoint_windows(Path::new(&path), Some(&to));
            let _ = app.emit(
                "document-moved",
                crate::commands::files::Moved {
                    from: path.clone(),
                    to: Some(to.to_string_lossy().into_owned()),
                },
            );
        }
    }
    for doc in state.windows.lock().unwrap().values_mut() {
        if let Some(folder) = &doc.folder {
            if let Ok(rel) = Path::new(folder).strip_prefix(&old) {
                doc.folder = Some(new.join(rel).to_string_lossy().into_owned());
            }
        }
    }
    windows::persist(app);
    allow_assets(app, &new);
    if let Err(e) = watch::start(app) {
        eprintln!("Still: couldn't watch the new library: {e}");
    }
    if let Err(e) = trash::trash(&old) {
        eprintln!("Still: couldn't move the old library to the Trash: {e}");
    }
    let _ = app.emit("settings-changed", &settings);
    let _ = app.emit("library-changed", ());
    Ok(settings)
}
