//! Moving files to the Trash with the system's own call, so the writer can
//! put them back from Finder (ARCHITECTURE.md section 5).

use std::path::Path;

#[cfg(target_os = "macos")]
pub fn trash(path: &Path) -> std::io::Result<()> {
    use objc2_foundation::{NSFileManager, NSString, NSURL};

    let url = NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()));
    NSFileManager::defaultManager()
        .trashItemAtURL_resultingItemURL_error(&url, None)
        .map_err(|e| std::io::Error::other(e.localizedDescription().to_string()))
}

#[cfg(not(target_os = "macos"))]
pub fn trash(_path: &Path) -> std::io::Result<()> {
    Err(std::io::Error::other(
        "Moving to the Trash is only supported on macOS.",
    ))
}
