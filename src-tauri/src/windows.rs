//! One window per document, `windows.json`, restoring windows on launch,
//! and quitting only after every window has saved (ARCHITECTURE.md
//! section 6).

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, TitleBarStyle, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder,
};

use crate::files::write_atomic;
use crate::state::{AppState, Frame, WindowDoc};

pub const SETTINGS_LABEL: &str = "settings";
const QUIT_WAIT: Duration = Duration::from_secs(3);

fn windows_file(state: &AppState) -> PathBuf {
    state.data_dir.join("windows.json")
}

pub fn title_for(path: Option<&str>) -> String {
    path.and_then(|p| Path::new(p).file_stem())
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "Untitled".into())
}

/// Opens a document window, or focuses the one already showing `doc.path`.
/// Returns the window's label.
pub fn open_window(app: &AppHandle, doc: WindowDoc) -> tauri::Result<String> {
    let state = app.state::<AppState>();
    if let Some(path) = &doc.path {
        let existing = state
            .windows
            .lock()
            .unwrap()
            .iter()
            .find(|(_, d)| d.path.as_ref() == Some(path))
            .map(|(l, _)| l.clone());
        if let Some(label) = existing {
            if let Some(w) = app.get_webview_window(&label) {
                let _ = w.unminimize();
                w.set_focus()?;
                return Ok(label);
            }
        }
    }
    let label = format!("doc-{}", state.next_window.fetch_add(1, Ordering::Relaxed));
    let frame = doc.frame;
    let title = title_for(doc.path.as_deref());
    state.windows.lock().unwrap().insert(label.clone(), doc);
    let mut builder = WebviewWindowBuilder::new(app, &label, WebviewUrl::default())
        .title(title)
        .min_inner_size(420.0, 320.0)
        .title_bar_style(TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(LogicalPosition::new(18.0, 22.0));
    builder = match frame {
        Some(f) => builder.inner_size(f.width, f.height).position(f.x, f.y),
        None => builder.inner_size(900.0, 760.0).center(),
    };
    if let Err(e) = builder.build() {
        state.windows.lock().unwrap().remove(&label);
        return Err(e);
    }
    persist(app);
    Ok(label)
}

/// Opens a file in a document window after checking it may be shown there:
/// inside the library, or a Markdown file in the writing-memory folder.
/// For Rust callers such as Settings › AI › Memory › Open.
pub fn open_document_window(app: &AppHandle, path: &Path) -> crate::error::CmdResult<()> {
    let state = app.state::<AppState>();
    let path = state.document(&path.to_string_lossy())?;
    open_window(
        app,
        WindowDoc {
            path: Some(path.to_string_lossy().into_owned()),
            ..WindowDoc::default()
        },
    )?;
    Ok(())
}

pub fn open_settings(app: &AppHandle, tab: Option<&str>) -> tauri::Result<()> {
    let state = app.state::<AppState>();
    if let Some(tab) = tab {
        *state.settings_tab.lock().unwrap() = tab.to_string();
    }
    if let Some(w) = app.get_webview_window(SETTINGS_LABEL) {
        if let Some(tab) = tab {
            let _ = app.emit_to(SETTINGS_LABEL, "menu-action", format!("tab:{tab}"));
        }
        return w.set_focus();
    }
    WebviewWindowBuilder::new(app, SETTINGS_LABEL, WebviewUrl::default())
        .title("Settings")
        .inner_size(620.0, 520.0)
        .resizable(false)
        .minimizable(false)
        .title_bar_style(TitleBarStyle::Overlay)
        .hidden_title(true)
        .center()
        .build()?;
    Ok(())
}

fn frame_of(w: &WebviewWindow) -> Option<Frame> {
    let scale = w.scale_factor().ok()?;
    let pos = w.outer_position().ok()?.to_logical::<f64>(scale);
    let size: LogicalSize<f64> = w.inner_size().ok()?.to_logical(scale);
    Some(Frame {
        x: pos.x,
        y: pos.y,
        width: size.width,
        height: size.height,
    })
}

/// Writes `windows.json`: every open window that shows a file, with its
/// frame and caret.
pub fn persist(app: &AppHandle) {
    let state = app.state::<AppState>();
    let docs: Vec<WindowDoc> = state
        .windows
        .lock()
        .unwrap()
        .iter()
        .filter(|(_, d)| d.path.is_some())
        .map(|(label, d)| {
            let mut d = d.clone();
            if let Some(w) = app.get_webview_window(label) {
                d.frame = frame_of(&w).or(d.frame);
            }
            d
        })
        .collect();
    if let Ok(text) = serde_json::to_vec_pretty(&docs) {
        let _ = fs::create_dir_all(&state.data_dir);
        if let Err(e) = write_atomic(&windows_file(&state), &text) {
            eprintln!("Writer: couldn't save windows.json: {e}");
        }
    }
}

/// Reopens the windows saved in `windows.json` whose files still exist in
/// the library. Returns how many opened.
pub fn restore(app: &AppHandle) -> usize {
    let state = app.state::<AppState>();
    let Ok(text) = fs::read_to_string(windows_file(&state)) else {
        return 0;
    };
    let docs: Vec<WindowDoc> = serde_json::from_str(&text).unwrap_or_default();
    let mut opened = 0;
    for doc in docs {
        let Some(path) = &doc.path else { continue };
        if !Path::new(path).is_file() || state.document(path).is_err() {
            continue;
        }
        if open_window(app, doc).is_ok() {
            opened += 1;
        }
    }
    opened
}

/// Called when a window closes for good.
pub fn forget(app: &AppHandle, label: &str) {
    let state = app.state::<AppState>();
    let removed = state.windows.lock().unwrap().remove(label).is_some();
    state.quit_pending.lock().unwrap().remove(label);
    if removed && !state.quitting.load(Ordering::SeqCst) {
        persist(app);
    }
}

/// Quits after every document window has saved, or after three seconds.
pub fn request_quit(app: &AppHandle) {
    let state = app.state::<AppState>();
    if state.quitting.swap(true, Ordering::SeqCst) {
        return;
    }
    let labels: Vec<String> = state.windows.lock().unwrap().keys().cloned().collect();
    state.quit_pending.lock().unwrap().extend(labels);
    let _ = app.emit("app-will-quit", ());
    let app = app.clone();
    std::thread::spawn(move || {
        let start = Instant::now();
        while start.elapsed() < QUIT_WAIT {
            if app
                .state::<AppState>()
                .quit_pending
                .lock()
                .unwrap()
                .is_empty()
            {
                break;
            }
            std::thread::sleep(Duration::from_millis(30));
        }
        // Windows are still open here, so their frames are saved too.
        persist(&app);
        app.exit(0);
    });
}

/// The document window the writer used last, for menu commands.
pub fn focused_document_window(app: &AppHandle) -> Option<String> {
    let state = app.state::<AppState>();
    let windows = state.windows.lock().unwrap();
    for label in windows.keys() {
        if let Some(w) = app.get_webview_window(label) {
            if w.is_focused().unwrap_or(false) {
                return Some(label.clone());
            }
        }
    }
    let last = state.last_focused.lock().unwrap().clone();
    last.filter(|l| windows.contains_key(l))
}
