//! Document windows and their tabs, `windows.json`, restoring windows on
//! launch, the hidden traffic lights, and quitting only after every window
//! has saved (ARCHITECTURE.md section 6).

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

/// Opens a new document window. Returns its label.
pub fn open_window(app: &AppHandle, doc: WindowDoc) -> tauri::Result<String> {
    let state = app.state::<AppState>();
    let label = format!("doc-{}", state.next_window.fetch_add(1, Ordering::Relaxed));
    let frame = doc.frame;
    let title = title_for(doc.active_path());
    state.windows.lock().unwrap().insert(label.clone(), doc);
    let mut builder = WebviewWindowBuilder::new(app, &label, WebviewUrl::default())
        .title(title)
        .min_inner_size(420.0, 320.0)
        .title_bar_style(TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(LogicalPosition::new(18.0, 20.0));
    builder = match frame {
        Some(f) => builder.inner_size(f.width, f.height).position(f.x, f.y),
        None => builder.inner_size(900.0, 760.0).center(),
    };
    match builder.build() {
        Ok(w) => set_traffic_lights(&w, false),
        Err(e) => {
            state.windows.lock().unwrap().remove(&label);
            return Err(e);
        }
    }
    persist(app);
    Ok(label)
}

/// Asks window `label` to show `path`: it selects the tab that shows it or
/// opens a new tab. The window is focused.
pub fn request_open(app: &AppHandle, label: &str, path: String) {
    let state = app.state::<AppState>();
    if let Some(doc) = state.windows.lock().unwrap().get_mut(label) {
        doc.open_requests.push(path);
    }
    let _ = app.emit_to(label, "open-requests", ());
    if let Some(w) = app.get_webview_window(label) {
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

/// Shows a file after checking it may be shown in a document window:
/// inside the library, or a Markdown file in the writing-memory folder.
/// Selects its tab when a window already shows it; otherwise it opens in a
/// new tab of the window the writer used last, or `new_window` asks for a
/// window of its own. For the sidebar, imports, Dock drops and Rust
/// callers such as Settings › AI › Memory › Open.
pub fn open_document(
    app: &AppHandle,
    path: &Path,
    new_window: bool,
) -> crate::error::CmdResult<()> {
    let state = app.state::<AppState>();
    let path = state
        .document(&path.to_string_lossy())?
        .to_string_lossy()
        .into_owned();
    let showing = state
        .windows
        .lock()
        .unwrap()
        .iter()
        .find(|(_, d)| d.has_path(&path))
        .map(|(l, _)| l.clone());
    let target = showing.or_else(|| {
        if new_window {
            return None;
        }
        // Several files dropped on the Dock at launch share the first window.
        focused_document_window(app)
            .or_else(|| state.windows.lock().unwrap().keys().next().cloned())
    });
    match target {
        Some(label) => request_open(app, &label, path),
        None => {
            open_window(app, WindowDoc::with_path(Some(path), None))?;
        }
    }
    Ok(())
}

/// The old name of `open_document`, for callers outside this group.
pub fn open_document_window(app: &AppHandle, path: &Path) -> crate::error::CmdResult<()> {
    open_document(app, path, false)
}

/// Shows or hides a document window's close, minimize and zoom buttons.
/// They are hidden while the tab bar is (section 6) and come back with it.
pub fn set_traffic_lights(window: &WebviewWindow, visible: bool) {
    #[cfg(target_os = "macos")]
    {
        let w = window.clone();
        let _ = window.run_on_main_thread(move || {
            use objc2_app_kit::{NSWindow, NSWindowButton};
            let Ok(ptr) = w.ns_window() else { return };
            // SAFETY: Tauri hands out the window's live NSWindow, and this
            // runs on the main thread as AppKit requires.
            let ns: &NSWindow = unsafe { &*(ptr as *const NSWindow) };
            for kind in [
                NSWindowButton::CloseButton,
                NSWindowButton::MiniaturizeButton,
                NSWindowButton::ZoomButton,
            ] {
                if let Some(button) = ns.standardWindowButton(kind) {
                    button.setHidden(!visible);
                }
            }
        });
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (window, visible);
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

/// Writes `windows.json`: every open window with a tab that shows a file,
/// with its frame and its tabs' carets. Untitled tabs are left out.
pub fn persist(app: &AppHandle) {
    let state = app.state::<AppState>();
    let docs: Vec<WindowDoc> = state
        .windows
        .lock()
        .unwrap()
        .iter()
        .filter(|(_, d)| d.tabs.iter().any(|t| t.path.is_some()))
        .map(|(label, d)| {
            let mut d = d.clone();
            let active = d.tabs.get(d.active).and_then(|t| t.path.clone());
            d.tabs.retain(|t| t.path.is_some());
            d.active = d.tabs.iter().position(|t| t.path == active).unwrap_or(0);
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

/// Reopens the windows saved in `windows.json`, with the tabs whose files
/// still exist in the library. Returns how many opened.
pub fn restore(app: &AppHandle) -> usize {
    let state = app.state::<AppState>();
    let Ok(text) = fs::read_to_string(windows_file(&state)) else {
        return 0;
    };
    let docs: Vec<WindowDoc> = serde_json::from_str(&text).unwrap_or_default();
    let mut opened = 0;
    for doc in docs {
        let mut doc = doc.upgrade();
        let active = doc.active_path().map(str::to_string);
        doc.tabs.retain(|t| {
            t.path.as_deref().is_some_and(|p| {
                // A tab with text left from a conflict reopens even if its file is gone.
                (Path::new(p).is_file() || t.unsaved.is_some()) && state.document(p).is_ok()
            })
        });
        if doc.tabs.is_empty() {
            continue;
        }
        doc.active = doc.tabs.iter().position(|t| t.path == active).unwrap_or(0);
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
