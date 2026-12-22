//! Watching the library folder (ARCHITECTURE.md sections 5 and 9).
//!
//! One recursive watcher covers both the open documents and the sidebar,
//! since every document lives in the library. After a short pause in the
//! events it tells the windows what changed, and moves a document's
//! feedback file when the document was renamed outside Writer.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, Receiver};
use std::time::{Duration, Instant};

use notify::{RecursiveMode, Watcher};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::files::{feedback_path, feedback_quotes, is_document, move_feedback};
use crate::state::AppState;

const SETTLE: Duration = Duration::from_millis(250);
const RENAME_WINDOW: Duration = Duration::from_secs(5);

#[derive(Clone, Serialize)]
pub struct PathPayload {
    pub path: String,
}

/// (Re)starts watching the current library folder. Replacing the watcher
/// drops the old one, which ends its thread.
pub fn start(app: &AppHandle) -> notify::Result<()> {
    let state = app.state::<AppState>();
    let root = state.library();
    let (tx, rx) = channel();
    let mut watcher = notify::recommended_watcher(move |res| {
        let _ = tx.send(res);
    })?;
    watcher.watch(&root, RecursiveMode::Recursive)?;
    *state.watcher.lock().unwrap() = Some(watcher);
    let app = app.clone();
    std::thread::Builder::new()
        .name("library-watcher".into())
        .spawn(move || run(app, root, rx))
        .map_err(|e| notify::Error::generic(&e.to_string()))?;
    Ok(())
}

fn run(app: AppHandle, root: PathBuf, rx: Receiver<notify::Result<notify::Event>>) {
    let mut recently_removed: Vec<(PathBuf, Instant)> = Vec::new();
    while let Ok(first) = rx.recv() {
        let mut paths = HashSet::new();
        collect(&mut paths, first);
        let deadline = Instant::now() + SETTLE;
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            match rx.recv_timeout(left) {
                Ok(ev) => collect(&mut paths, ev),
                Err(_) => break,
            }
        }
        handle(&app, &root, paths, &mut recently_removed);
    }
}

fn collect(paths: &mut HashSet<PathBuf>, ev: notify::Result<notify::Event>) {
    if let Ok(ev) = ev {
        if !ev.kind.is_access() {
            paths.extend(ev.paths);
        }
    }
}

/// True for paths Writer ignores: anything under a hidden folder or file,
/// including the temporary files atomic saves write.
fn hidden_under(root: &Path, path: &Path) -> bool {
    path.strip_prefix(root)
        .map(|rel| {
            rel.components()
                .any(|c| c.as_os_str().to_string_lossy().starts_with('.'))
        })
        .unwrap_or(true)
}

/// FSEvents reports resolved paths; the library folder setting may not be.
fn resolve(root: &Path) -> PathBuf {
    root.canonicalize().unwrap_or_else(|_| root.to_path_buf())
}

fn handle(
    app: &AppHandle,
    root: &Path,
    paths: HashSet<PathBuf>,
    recently_removed: &mut Vec<(PathBuf, Instant)>,
) {
    let root = resolve(root);
    let paths: Vec<PathBuf> = paths
        .into_iter()
        .filter(|p| !hidden_under(&root, p))
        .collect();
    if paths.is_empty() {
        return;
    }
    let state = app.state::<AppState>();
    let _ = app.emit("library-changed", ());

    let open: Vec<(String, String)> = state
        .windows
        .lock()
        .unwrap()
        .iter()
        .flat_map(|(l, d)| {
            d.tabs
                .iter()
                .filter_map(|t| t.path.clone().map(|p| (l.clone(), p)))
        })
        .collect();
    for (label, path) in open {
        if paths.iter().any(|p| p == Path::new(&path)) {
            let _ = app.emit_to(
                label.as_str(),
                "document-changed-on-disk",
                PathPayload { path },
            );
        }
    }

    // Follow renames made outside Writer: a document with feedback vanished,
    // and a new one appeared within five seconds holding at least half of
    // the feedback's quotes.
    let feedback_dir = state.feedback_dir();
    recently_removed.retain(|(_, at)| at.elapsed() < RENAME_WINDOW);
    for p in paths.iter().filter(|p| is_document(p) && !p.exists()) {
        if feedback_path(&feedback_dir, p).exists() {
            recently_removed.push((p.clone(), Instant::now()));
        }
    }
    for new in paths.iter().filter(|p| is_document(p) && p.is_file()) {
        if feedback_path(&feedback_dir, new).exists() {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(new) else {
            continue;
        };
        let found = recently_removed.iter().position(|(old, _)| {
            let quotes = feedback_quotes(&feedback_dir, old);
            !quotes.is_empty()
                && quotes.iter().filter(|q| text.contains(q.as_str())).count() * 2 >= quotes.len()
        });
        if let Some(i) = found {
            let (old, _) = recently_removed.remove(i);
            if let Err(e) = move_feedback(&feedback_dir, &old, new) {
                eprintln!("Writer: couldn't move feedback for {}: {e}", new.display());
            }
        }
    }
}
