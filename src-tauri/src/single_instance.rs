//! One Still per desktop session on Linux (ARCHITECTURE.md section 6).
//! macOS starts an app once and sends it files from the Dock; on Linux every
//! launch is a new process, and two would write the same settings and
//! `windows.json`. So a launch first offers its files to a running Still
//! over a socket in `$XDG_RUNTIME_DIR` and quits if one answers.

use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::PathBuf;

use tauri::{AppHandle, Manager};

use crate::commands::library::open_dropped;
use crate::state::WindowDoc;
use crate::windows;

fn socket() -> Option<PathBuf> {
    std::env::var_os("XDG_RUNTIME_DIR")
        .map(|dir| PathBuf::from(dir).join("com.gregthegreek.still.sock"))
}

/// The files named on the command line, as file managers pass them.
pub fn launch_files() -> Vec<PathBuf> {
    let cwd = std::env::current_dir().unwrap_or_default();
    std::env::args_os()
        .skip(1)
        .map(|a| cwd.join(a))
        .filter(|p| p.is_file())
        .collect()
}

/// Sends this launch's files to a running Still. True when one took them.
pub fn hand_off(files: &[PathBuf]) -> bool {
    let Some(path) = socket() else { return false };
    let Ok(mut stream) = UnixStream::connect(path) else {
        return false;
    };
    let mut message = String::new();
    for f in files {
        message.push_str(&f.to_string_lossy());
        message.push('\n');
    }
    stream.write_all(message.as_bytes()).is_ok()
}

/// Listens for later launches: their files open as Dock drops do, and a
/// launch without files brings the last window forward.
pub fn listen(app: &AppHandle) {
    let Some(path) = socket() else { return };
    // A socket left by a Still that crashed answers nobody.
    let _ = std::fs::remove_file(&path);
    let listener = match UnixListener::bind(&path) {
        Ok(l) => l,
        Err(e) => {
            eprintln!("Still: couldn't listen for other launches: {e}");
            return;
        }
    };
    let app = app.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let files: Vec<PathBuf> = BufReader::new(stream)
                .lines()
                .map_while(Result::ok)
                .filter(|l| !l.is_empty())
                .map(PathBuf::from)
                .collect();
            if files.is_empty() {
                let window = windows::focused_document_window(&app)
                    .and_then(|label| app.get_webview_window(&label));
                match window {
                    Some(w) => {
                        let _ = w.unminimize();
                        let _ = w.set_focus();
                    }
                    None => {
                        let _ = windows::open_window(&app, WindowDoc::with_path(None, None));
                    }
                }
            } else {
                open_dropped(&app, files);
            }
        }
    });
}
