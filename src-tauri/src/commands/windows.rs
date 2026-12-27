//! Window commands: a window's tabs, opening documents in tabs, and
//! the handshake that lets every window save before Still quits.

use std::path::Path;

use serde::Serialize;
use tauri::{AppHandle, Manager, State, WebviewWindow};

use crate::error::CmdResult;
use crate::state::{AppState, TabDoc, WindowDoc};
use crate::windows::{self, SETTINGS_LABEL};

#[derive(Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum WindowInit {
    Document {
        tabs: Vec<TabDoc>,
        active: usize,
        folder: String,
        practice_width: Option<u32>,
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
        tabs: doc.tabs,
        active: doc.active,
        folder: doc
            .folder
            .unwrap_or_else(|| library.to_string_lossy().into_owned()),
        practice_width: doc.practice_width,
    }
}

/// Remembers the Practice panel's width in this window, for windows.json.
#[tauri::command]
pub fn set_window_practice_width(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppState>,
    width: u32,
) {
    state
        .windows
        .lock()
        .unwrap()
        .entry(window.label().to_string())
        .or_default()
        .practice_width = Some(width);
    windows::persist(&app);
}

/// Records the window's tabs, for restoring them and for routing
/// file-change events. Called when a tab's document, the tab in front, a
/// caret or the folder changes, and before quitting.
#[tauri::command]
pub fn set_window_tabs(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppState>,
    mut tabs: Vec<TabDoc>,
    active: usize,
    folder: Option<String>,
) -> CmdResult<()> {
    for tab in tabs.iter_mut() {
        if let Some(p) = &tab.path {
            tab.path = Some(state.document(p)?.to_string_lossy().into_owned());
        }
    }
    let (changed, title) = {
        let mut map = state.windows.lock().unwrap();
        let doc = map.entry(window.label().to_string()).or_default();
        let paths = |d: &[TabDoc]| d.iter().map(|t| t.path.clone()).collect::<Vec<_>>();
        let changed = paths(&doc.tabs) != paths(&tabs) || doc.active != active;
        doc.tabs = tabs;
        doc.active = active.min(doc.tabs.len().saturating_sub(1));
        if folder.is_some() {
            doc.folder = folder;
        }
        (changed, windows::title_for(doc.active_path()))
    };
    if changed {
        window.set_title(&title)?;
        windows::persist(&app);
    }
    Ok(())
}

/// The documents Still asked this window to show since the last call, as
/// new tabs or by selecting the tab that shows them (see `request_open`).
#[tauri::command]
pub fn take_open_requests(window: WebviewWindow, state: State<'_, AppState>) -> Vec<String> {
    state
        .windows
        .lock()
        .unwrap()
        .get_mut(window.label())
        .map(|d| std::mem::take(&mut d.open_requests))
        .unwrap_or_default()
}

/// Shows `path`: selects the tab that shows it in any window, or opens it
/// in a new tab of the window the writer used last. `new_window` opens it
/// in a window of its own instead. Without a path, opens a new window with
/// an untitled tab, creating documents in `folder`.
#[tauri::command]
pub fn open_window(
    app: AppHandle,
    path: Option<String>,
    folder: Option<String>,
    new_window: Option<bool>,
) -> CmdResult<()> {
    match path {
        Some(p) => windows::open_document(&app, Path::new(&p), new_window.unwrap_or(false)),
        None => {
            windows::open_window(&app, WindowDoc::with_path(None, folder))?;
            Ok(())
        }
    }
}

/// Shows or hides the window's traffic lights, which follow the tab bar.
#[tauri::command]
pub fn set_window_chrome(window: WebviewWindow, visible: bool) {
    windows::set_traffic_lights(&window, visible);
}

#[tauri::command]
pub fn open_settings(app: AppHandle, tab: Option<String>) -> CmdResult<()> {
    windows::open_settings(&app, tab.as_deref())?;
    Ok(())
}

/// A window has saved after `app-will-quit`. It reports its tabs with
/// `set_window_tabs` first, including text a conflict kept from saving.
#[tauri::command]
pub fn ready_to_quit(window: WebviewWindow, state: State<'_, AppState>) {
    state.quit_pending.lock().unwrap().remove(window.label());
}

/// The focused window's View modes, shown as checkmarks in the menu bar.
#[tauri::command]
pub fn set_menu_checks(app: AppHandle, checks: std::collections::HashMap<String, bool>) {
    crate::menu::set_checks(&app, &checks);
}
