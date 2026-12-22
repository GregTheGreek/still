//! Document commands (ARCHITECTURE.md section 6). Every path must be inside
//! the library folder.

use std::path::Path;

use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

use crate::error::CmdResult;
use crate::files::{self, DocumentFile};
use crate::state::AppState;
use crate::{library, trash, windows};

#[derive(Serialize)]
pub struct Saved {
    pub mtime: u64,
}

#[derive(Clone, Serialize)]
pub struct Moved {
    pub from: String,
    /// `None` when the document went to the Trash.
    pub to: Option<String>,
    /// True for a rename the writer chose; the name then stops following
    /// the first line.
    pub renamed: bool,
}

#[tauri::command]
pub fn open_document(state: State<'_, AppState>, path: String) -> CmdResult<DocumentFile> {
    let path = state.document(&path)?;
    files::read_document(&path)
}

#[tauri::command]
pub async fn save_document(
    state: State<'_, AppState>,
    path: String,
    text: String,
    expected_mtime: Option<u64>,
) -> CmdResult<Saved> {
    let path = state.document(&path)?;
    let mtime = tauri::async_runtime::spawn_blocking(move || {
        files::save_document(&path, &text, expected_mtime)
    })
    .await
    .map_err(|e| crate::error::CommandError::Io(e.to_string()))??;
    Ok(Saved { mtime })
}

#[tauri::command]
pub fn create_document(
    state: State<'_, AppState>,
    folder: String,
    first_line: String,
) -> CmdResult<String> {
    let folder = state.inside(&folder)?;
    Ok(files::create_document(&folder, &first_line)?
        .to_string_lossy()
        .into_owned())
}

/// Moves the feedback file, repoints windows and tells every window.
fn moved(app: &AppHandle, state: &AppState, from: &Path, to: Option<&Path>, renamed: bool) {
    if let Some(to) = to {
        if let Err(e) = files::move_feedback(&state.feedback_dir(), from, to) {
            eprintln!("Writer: couldn't move feedback: {e}");
        }
    }
    for label in state.repoint_windows(from, to) {
        if let Some(w) = tauri::Manager::get_webview_window(app, &label) {
            let _ = w.set_title(&windows::title_for(to.and_then(|p| p.to_str())));
        }
    }
    let _ = app.emit(
        "document-moved",
        Moved {
            from: from.to_string_lossy().into_owned(),
            to: to.map(|p| p.to_string_lossy().into_owned()),
            renamed,
        },
    );
    windows::persist(app);
}

#[tauri::command]
pub fn rename_document(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    new_name: String,
) -> CmdResult<String> {
    let from = state.inside(&path)?;
    let to = files::rename_document(&from, &new_name)?;
    moved(&app, &state, &from, Some(&to), true);
    Ok(to.to_string_lossy().into_owned())
}

/// Renames an automatically named document after its first line.
#[tauri::command]
pub fn retitle_document(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    first_line: String,
) -> CmdResult<String> {
    let from = state.inside(&path)?;
    let to = files::retitle_document(&from, &first_line)?;
    if to != from {
        moved(&app, &state, &from, Some(&to), false);
    }
    Ok(to.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn move_document(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    folder: String,
) -> CmdResult<String> {
    let from = state.inside(&path)?;
    let folder = state.inside(&folder)?;
    let to = files::move_document(&from, &folder)?;
    if to != from {
        moved(&app, &state, &from, Some(&to), false);
    }
    Ok(to.to_string_lossy().into_owned())
}

/// Moves a document to the Trash. Its feedback file stays, so the feedback
/// is back if the writer puts the file back.
#[tauri::command]
pub fn trash_document(app: AppHandle, state: State<'_, AppState>, path: String) -> CmdResult<()> {
    let path = state.inside(&path)?;
    if path == state.library().canonicalize()? {
        return Err(crate::error::CommandError::Invalid(
            "The library folder itself can't be moved to the Trash.".into(),
        ));
    }
    trash::trash(&path)?;
    moved(&app, &state, &path, None, false);
    Ok(())
}

/// Copies a pasted or dropped image next to the document and returns the
/// relative path to link to. The image itself may come from anywhere.
#[tauri::command]
pub fn copy_image(
    state: State<'_, AppState>,
    doc_path: String,
    src_path: String,
) -> CmdResult<String> {
    let doc = state.inside(&doc_path)?;
    library::copy_image(&doc, Path::new(&src_path))
}
