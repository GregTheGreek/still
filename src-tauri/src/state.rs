//! State shared by Still's file, library and window commands.

use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::error::CmdResult;
use crate::pages::AiOffPages;
use crate::practice::PracticeStore;
use crate::settings::Settings;

/// A window's frame in logical points.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct Frame {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// One tab of a document window. Saved in `windows.json` when it has a file.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TabDoc {
    pub path: Option<String>,
    /// Caret position as the editor reports it.
    #[serde(default)]
    pub caret: u64,
    /// True while the file name still follows the document's first line.
    #[serde(default)]
    pub auto_name: bool,
    /// Text that couldn't be saved at quit because the file had changed on
    /// disk or vanished; the tab shows it again with the conflict bar.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unsaved: Option<String>,
}

/// What a document window shows: its tabs (section 6). Saved in
/// `windows.json` for the windows that have a tab with a file, so they
/// reopen on the next launch.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowDoc {
    #[serde(default)]
    pub tabs: Vec<TabDoc>,
    /// Index of the tab in front.
    #[serde(default)]
    pub active: usize,
    /// The folder new documents in this window are created in.
    #[serde(default)]
    pub folder: Option<String>,
    #[serde(default)]
    pub frame: Option<Frame>,
    /// The Practice panel's width in this window, once the writer resizes it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub practice_width: Option<u32>,
    /// Documents to open in this window, as new tabs or by selecting the
    /// tab that shows them. The frontend drains this with `take_open_requests`
    /// when it starts and on every `open-requests` event, so a request made
    /// before the window has loaded isn't lost.
    #[serde(skip)]
    pub open_requests: Vec<String>,
    /// `windows.json` from before tabs kept one document per window.
    #[serde(default, skip_serializing)]
    path: Option<String>,
    #[serde(default, skip_serializing)]
    caret: u64,
    #[serde(default, skip_serializing)]
    auto_name: bool,
}

impl WindowDoc {
    /// A window with one tab showing `path`, or one untitled tab.
    pub fn with_path(path: Option<String>, folder: Option<String>) -> Self {
        WindowDoc {
            tabs: vec![TabDoc {
                path,
                ..TabDoc::default()
            }],
            folder,
            ..WindowDoc::default()
        }
    }

    /// Turns a window saved before tabs into one with a single tab.
    pub fn upgrade(mut self) -> Self {
        if self.tabs.is_empty() {
            if let Some(path) = self.path.take() {
                self.tabs.push(TabDoc {
                    path: Some(path),
                    caret: self.caret,
                    auto_name: self.auto_name,
                    unsaved: None,
                });
            }
        }
        self
    }

    pub fn has_path(&self, path: &str) -> bool {
        self.tabs.iter().any(|t| t.path.as_deref() == Some(path))
    }

    pub fn active_path(&self) -> Option<&str> {
        self.tabs.get(self.active).and_then(|t| t.path.as_deref())
    }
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
    /// Pages with AI turned off.
    pub ai_off: AiOffPages,
    /// The active practice plan and its drafts.
    pub practice: PracticeStore,
}

impl AppState {
    pub fn new(settings: Settings, data_dir: PathBuf) -> Self {
        AppState {
            settings,
            ai_off: AiOffPages::load(&data_dir),
            practice: PracticeStore::load(&data_dir),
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

    /// Points every tab showing `from`, or a document inside the folder
    /// `from`, at its new place under `to` (or at nothing), and moves each
    /// window's folder for new documents the same way. Returns the labels
    /// of the windows that had such a tab.
    pub fn repoint_windows(&self, from: &Path, to: Option<&Path>) -> Vec<String> {
        let mut labels = Vec::new();
        let from = from.to_string_lossy();
        let to = to.map(|p| p.to_string_lossy());
        for (label, doc) in self.windows.lock().unwrap().iter_mut() {
            let mut hit = false;
            for tab in doc.tabs.iter_mut() {
                let Some(path) = tab.path.as_deref() else {
                    continue;
                };
                if crate::library::rebase(path, &from, "").is_some() {
                    tab.path = to
                        .as_ref()
                        .and_then(|t| crate::library::rebase(path, &from, t));
                    hit = true;
                }
            }
            if let Some(folder) = doc.folder.as_deref() {
                if crate::library::rebase(folder, &from, "").is_some() {
                    doc.folder = to
                        .as_ref()
                        .and_then(|t| crate::library::rebase(folder, &from, t));
                }
            }
            if hit {
                labels.push(label.clone());
            }
        }
        labels
    }
}
