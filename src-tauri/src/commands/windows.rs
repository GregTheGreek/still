//! Window commands: what a window shows, opening documents in windows, and
//! the handshake that lets every window save before Writer quits.

use std::path::Path;

use serde::Serialize;
use tauri::{AppHandle, Manager, State, WebviewWindow};

use crate::error::CmdResult;
use crate::state::{AppState, WindowDoc};
use crate::windows::{self, SETTINGS_LABEL};

#[derive(Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum WindowInit {
    Document {
        path: Option<String>,
        caret: u64,
        auto_name: bool,
        folder: String,
        welcome: bool,
        unsaved: Option<String>,
    },
    Settings {
        tab: String,
        version: String,
    },
}

#[tauri::command]
pub fn window_init(window: WebviewWindow, state: State<'_, AppState>) -> WindowInit {
    if window.label() == SETTINGS_LABEL {
        return WindowInit::Settings {
            tab: state.settings_tab.lock().unwrap().clone(),
            version: window.package_info().version.to_string(),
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
        unsaved: doc.unsaved,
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
        Some(p) => Some(state.document(&p)?.to_string_lossy().into_owned()),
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
/// Without a path, opens a new untitled document in `folder`.
#[tauri::command]
pub fn open_window(app: AppHandle, path: Option<String>, folder: Option<String>) -> CmdResult<()> {
    match path {
        Some(p) => windows::open_document_window(&app, Path::new(&p)),
        None => {
            windows::open_window(
                &app,
                WindowDoc {
                    folder,
                    ..WindowDoc::default()
                },
            )?;
            Ok(())
        }
    }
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
    let path = state.document(&path)?.to_string_lossy().into_owned();
    let other = state
        .windows
        .lock()
        .unwrap()
        .iter()
        .find(|(l, d)| *l != window.label() && d.path.as_deref() == Some(path.as_str()))
        .map(|(l, _)| l.clone());
    match other.and_then(|l| app.get_webview_window(&l)) {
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

/// A window has saved after `app-will-quit`. `unsaved` is text it couldn't
/// save because of a conflict, kept for the next launch.
#[tauri::command]
pub fn ready_to_quit(
    window: WebviewWindow,
    state: State<'_, AppState>,
    caret: Option<u64>,
    unsaved: Option<String>,
) {
    if let Some(doc) = state.windows.lock().unwrap().get_mut(window.label()) {
        if let Some(caret) = caret {
            doc.caret = caret;
        }
        doc.unsaved = unsaved;
    }
    state.quit_pending.lock().unwrap().remove(window.label());
}

/// The focused window's View modes, shown as checkmarks in the menu bar.
#[tauri::command]
pub fn set_menu_checks(app: AppHandle, checks: std::collections::HashMap<String, bool>) {
    crate::menu::set_checks(&app, &checks);
}
