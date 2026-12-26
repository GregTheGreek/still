//! The opt-in updater (ARCHITECTURE.md section 6). Nothing here touches the
//! network unless the writer presses Check Now or turns on automatic checks.

use std::fs;
use std::sync::atomic::Ordering;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::UpdaterExt;

use crate::error::{CmdResult, CommandError};
use crate::state::AppState;

const DAY: Duration = Duration::from_secs(24 * 60 * 60);
const WAKE: Duration = Duration::from_secs(60 * 60);

#[derive(Debug, Clone, Serialize)]
pub struct UpdateInfo {
    pub version: String,
    pub notes: Option<String>,
}

fn has_key(app: &AppHandle) -> bool {
    app.config()
        .plugins
        .0
        .get("updater")
        .and_then(|u| u["pubkey"].as_str())
        .map(|k| !k.trim().is_empty())
        .unwrap_or(false)
}

/// Checks the newest GitHub release. `Ok(None)` means Still is up to date.
pub async fn check(app: &AppHandle) -> CmdResult<Option<UpdateInfo>> {
    if !has_key(app) {
        return Err(CommandError::Invalid(
            "This build of Still has no update key, so it can't check for updates.".into(),
        ));
    }
    let updater = app.updater().map_err(|e| CommandError::Io(e.to_string()))?;
    let update = updater
        .check()
        .await
        .map_err(|e| CommandError::Io(e.to_string()))?;
    let state = app.state::<AppState>();
    let _ = fs::write(
        state.data_dir.join("last-update-check"),
        now_secs().to_string(),
    );
    let info = update.as_ref().map(|u| UpdateInfo {
        version: u.version.clone(),
        notes: u.body.clone(),
    });
    *state.pending_update.lock().unwrap() = update;
    Ok(info)
}

/// Downloads and installs the update found by the last check, then restarts
/// Still into it the way quitting does: every window saves first, and the
/// windows and tabs reopen.
pub async fn install(app: &AppHandle) -> CmdResult<()> {
    let update = app
        .state::<AppState>()
        .pending_update
        .lock()
        .unwrap()
        .take()
        .ok_or_else(|| CommandError::NotFound("There is no update to install.".into()))?;
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|e| CommandError::Io(e.to_string()))?;
    crate::windows::request_quit(app, true);
    Ok(())
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Starts the daily check when automatic updates are on. The loop ends by
/// itself once the writer turns them off.
pub fn start_automatic(app: &AppHandle) {
    let state = app.state::<AppState>();
    if !state.settings.automatic_updates() || !has_key(app) {
        return;
    }
    if state.update_loop_running.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        loop {
            let state = app.state::<AppState>();
            if !state.settings.automatic_updates() {
                break;
            }
            let last: u64 = fs::read_to_string(state.data_dir.join("last-update-check"))
                .ok()
                .and_then(|s| s.trim().parse().ok())
                .unwrap_or(0);
            if now_secs().saturating_sub(last) >= DAY.as_secs() {
                if let Ok(Some(info)) = tauri::async_runtime::block_on(check(&app)) {
                    let _ = app.emit("update-available", info);
                }
            }
            std::thread::sleep(WAKE);
        }
        app.state::<AppState>()
            .update_loop_running
            .store(false, Ordering::SeqCst);
    });
}
