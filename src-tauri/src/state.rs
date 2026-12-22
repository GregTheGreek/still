//! State shared by Writer's file, library and window commands.

use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::error::CmdResult;
use crate::settings::Settings;

/// A window's frame in logical points.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct Frame {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// What a document window shows. Saved in `windows.json` for the windows
/// that have a file, so they reopen on the next launch.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowDoc {
    pub path: Option<String>,
    /// Caret position as the editor reports it.
    #[serde(default)]
    pub caret: u64,
    /// True while the file name still follows the document's first line.
    #[serde(default)]
    pub auto_name: bool,
    /// The folder new documents in this window are created in.
    #[serde(default)]
    pub folder: Option<String>,
    #[serde(default)]
    pub frame: Option<Frame>,
    /// Text that couldn't be saved at quit because the file had changed on
    /// disk or vanished; the window shows it again with the conflict bar.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unsaved: Option<String>,
    /// First launch: the window shows the welcome notice.
    #[serde(skip)]
    pub welcome: bool,
}

pub struct AppState {
    pub settings: Settings,
    pub data_dir: PathBuf,
    /// Document windows by label.
    pub windows: Mutex<BTreeMap<String, WindowDoc>>,
    pub last_focused: Mutex<Option<String>>,
    pub next_window: AtomicU64,
    /// The tab the Settings window opens on.
    pub settings_tab: Mutex<String>,
    pub watcher: Mutex<Option<notify::RecommendedWatcher>>,
    /// Each search bumps this; a running search stops when it changes.
    pub search_generation: AtomicU64,
    pub quitting: AtomicBool,
    /// Windows that haven't finished their last save before quitting.
    pub quit_pending: Mutex<HashSet<String>>,
    pub update_loop_running: AtomicBool,
    pub pending_update: Mutex<Option<tauri_plugin_updater::Update>>,
}

impl AppState {
    pub fn new(settings: Settings, data_dir: PathBuf) -> Self {
        AppState {
            settings,
            data_dir,
            windows: Mutex::new(BTreeMap::new()),
            last_focused: Mutex::new(None),
            next_window: AtomicU64::new(1),
            settings_tab: Mutex::new("writing".into()),
            watcher: Mutex::new(None),
            search_generation: AtomicU64::new(0),
            quitting: AtomicBool::new(false),
            quit_pending: Mutex::new(HashSet::new()),
            update_loop_running: AtomicBool::new(false),
            pending_update: Mutex::new(None),
        }
    }

    pub fn library(&self) -> PathBuf {
        self.settings.library_folder()
    }

    /// Resolves a path the frontend sent and refuses it unless it is inside
    /// the library folder.
    pub fn inside(&self, path: &str) -> CmdResult<PathBuf> {
        crate::library::inside(&self.library(), Path::new(path))
    }

    /// Like `inside`, but also accepts Markdown files in the writing-memory
    /// folder, which Settings › AI opens in a document window. Only the
    /// commands a document window uses to open, save and track its file
    /// take this; rename, move, Trash and the rest stay in the library.
    pub fn document(&self, path: &str) -> CmdResult<PathBuf> {
        crate::library::document_path(
            &self.library(),
            &self.data_dir.join("memory"),
            Path::new(path),
        )
    }

    pub fn feedback_dir(&self) -> PathBuf {
        self.data_dir.join("feedback")
    }

    /// Points every window showing `from` at `to` (or at nothing).
    pub fn repoint_windows(&self, from: &Path, to: Option<&Path>) -> Vec<String> {
        let mut labels = Vec::new();
        let from = from.to_string_lossy();
        for (label, doc) in self.windows.lock().unwrap().iter_mut() {
            if doc.path.as_deref() == Some(&*from) {
                doc.path = to.map(|p| p.to_string_lossy().into_owned());
                labels.push(label.clone());
            }
        }
        labels
    }
}
