//! Window commands: what a window shows, opening documents in windows, and
//! the handshake that lets every window save before Writer quits.

use serde::Serialize;
use tauri::{AppHandle, State, WebviewWindow};

use crate::error::CmdResult;
use crate::state::{AppState, WindowDoc};
use crate::windows::{self, SETTINGS_LABEL};

#[derive(Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum WindowInit {
    Document {
        path: Option<String>,
        caret: u64,
        auto_name: bool,
        folder: String,
        welcome: bool,
    },
    Settings {
        tab: String,
    },
}

#[tauri::command]
pub fn window_init(window: WebviewWindow, state: State<'_, AppState>) -> WindowInit {
    if window.label() == SETTINGS_LABEL {
        return WindowInit::Settings {
            tab: state.settings_tab.lock().unwrap().clone(),
        };
    }
    let doc = state
        .windows
        .lock()
        .unwrap()
        .get(window.label())
        .cloned()
        .unwrap_or_default();
    let library = state.library();
    WindowInit::Document {
        path: doc.path,
        caret: doc.caret,
        auto_name: doc.auto_name,
        folder: doc
            .folder
            .unwrap_or_else(|| library.to_string_lossy().into_owned()),
        welcome: doc.welcome,
    }
}

/// Records what the window shows, for restoring it and for routing
/// file-change events. Called when the document, caret or folder changes.
#[tauri::command]
pub fn set_window_document(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppState>,
    path: Option<String>,
    caret: u64,
    auto_name: bool,
    folder: Option<String>,
) -> CmdResult<()> {
    let path = match path {
        Some(p) => Some(state.inside(&p)?.to_string_lossy().into_owned()),
        None => None,
    };
    let changed_path = {
        let mut map = state.windows.lock().unwrap();
        let doc = map.entry(window.label().to_string()).or_default();
        let changed = doc.path != path;
        doc.path = path.clone();
        doc.caret = caret;
        doc.auto_name = auto_name;
        if folder.is_some() {
            doc.folder = folder;
        }
        changed
    };
    if changed_path {
        window.set_title(&windows::title_for(path.as_deref()))?;
        windows::persist(&app);
    }
    Ok(())
}

/// Opens `path` in its own window, or focuses the window that shows it.
/// Without a path, opens a new untitled document.
#[tauri::command]
pub fn open_window(
    app: AppHandle,
    state: State<'_, AppState>,
    path: Option<String>,
    folder: Option<String>,
) -> CmdResult<()> {
    let path = match path {
        Some(p) => Some(state.inside(&p)?.to_string_lossy().into_owned()),
        None => None,
    };
    windows::open_window(
        &app,
        WindowDoc {
            path,
            folder,
            ..WindowDoc::default()
        },
    )?;
    Ok(())
}

/// The label of another window already showing `path`, if any; it is
/// focused. A window uses this before replacing its own document.
#[tauri::command]
pub fn focus_document_window(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppState>,
    path: String,
) -> CmdResult<bool> {
    let path = state.inside(&path)?.to_string_lossy().into_owned();
    let other = state
        .windows
        .lock()
        .unwrap()
        .iter()
        .find(|(l, d)| *l != window.label() && d.path.as_deref() == Some(path.as_str()))
        .map(|(l, _)| l.clone());
    match other.and_then(|l| tauri::Manager::get_webview_window(&app, &l)) {
        Some(w) => {
            let _ = w.unminimize();
            w.set_focus()?;
            Ok(true)
        }
        None => Ok(false),
    }
}

#[tauri::command]
pub fn open_settings(app: AppHandle, tab: Option<String>) -> CmdResult<()> {
    windows::open_settings(&app, tab.as_deref())?;
    Ok(())
}

/// A window has saved after `app-will-quit`.
#[tauri::command]
pub fn ready_to_quit(window: WebviewWindow, state: State<'_, AppState>, caret: Option<u64>) {
    if let Some(caret) = caret {
        if let Some(doc) = state.windows.lock().unwrap().get_mut(window.label()) {
            doc.caret = caret;
        }
    }
    state.quit_pending.lock().unwrap().remove(window.label());
}
