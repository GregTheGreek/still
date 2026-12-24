//! Opening links from the document in the default browser or mail app
//! (ARCHITECTURE.md sections 4 and 15): `/usr/bin/open` on the Mac and
//! `xdg-open` on Linux, no opener plugin.

use std::process::Command;

use crate::error::{CmdResult, CommandError};

/// The system's command for opening a URL or file with its default app.
pub fn system_open() -> Command {
    Command::new(if cfg!(target_os = "macos") {
        "/usr/bin/open"
    } else {
        "xdg-open"
    })
}

/// Only web and mail links: a link in a document must not run a file or app.
fn allowed(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    ["http://", "https://", "mailto:"]
        .iter()
        .any(|scheme| lower.starts_with(scheme))
        && !url.chars().any(char::is_control)
}

#[tauri::command]
pub fn open_url(url: String) -> CmdResult<()> {
    if !allowed(&url) {
        return Err(CommandError::Invalid(format!(
            "Still opens only web and mail links, not “{url}”."
        )));
    }
    system_open()
        .arg(&url)
        .spawn()
        .map_err(|e| CommandError::Io(e.to_string()))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::allowed;

    #[test]
    fn opens_only_web_and_mail_links() {
        assert!(allowed("https://example.com/a?b=c"));
        assert!(allowed("HTTP://example.com"));
        assert!(allowed("mailto:greg@example.com"));
        for bad in [
            "file:///Applications/Calculator.app",
            "/Applications/Calculator.app",
            "javascript:alert(1)",
            "-a Calculator",
            "https://example.com/\nx",
        ] {
            assert!(!allowed(bad), "{bad}");
        }
    }
}
