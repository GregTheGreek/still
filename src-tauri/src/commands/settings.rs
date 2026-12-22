//! Settings and update commands (ARCHITECTURE.md section 6).

use serde_json::Value;
use tauri::{AppHandle, Emitter, State};

use crate::error::CmdResult;
use crate::state::AppState;
use crate::updater::{self, UpdateInfo};

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> Value {
    state.settings.get()
}

/// Merges `patch` into the settings, saves them and sends the result to
/// every window as `settings-changed`.
#[tauri::command]
pub fn set_settings(app: AppHandle, state: State<'_, AppState>, patch: Value) -> CmdResult<Value> {
    let settings = state.settings.apply_patch(&patch)?;
    let _ = app.emit("settings-changed", &settings);
    if !patch["ai"]["enabled"].is_null() {
        crate::menu::refresh(&app)?;
    }
    if !patch["updates"]["automatic"].is_null() {
        updater::start_automatic(&app);
    }
    Ok(settings)
}

#[tauri::command]
pub async fn check_for_update(app: AppHandle) -> CmdResult<Option<UpdateInfo>> {
    updater::check(&app).await
}

#[tauri::command]
pub async fn install_update(app: AppHandle) -> CmdResult<()> {
    updater::install(&app).await
}
