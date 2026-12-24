//! Moving files to the Trash with the system's own call, so the writer can
//! put them back from Finder, or from the file manager's Trash on Linux
//! (ARCHITECTURE.md section 5).

use std::path::Path;

#[cfg(target_os = "macos")]
pub fn trash(path: &Path) -> std::io::Result<()> {
    use objc2_foundation::{NSFileManager, NSString, NSURL};

    let url = NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()));
    NSFileManager::defaultManager()
        .trashItemAtURL_resultingItemURL_error(&url, None)
        .map_err(|e| std::io::Error::other(e.localizedDescription().to_string()))
}

/// GIO follows the freedesktop.org Trash specification, which every Linux
/// file manager reads.
#[cfg(target_os = "linux")]
pub fn trash(path: &Path) -> std::io::Result<()> {
    use gio::prelude::FileExt;

    gio::File::for_path(path)
        .trash(gio::Cancellable::NONE)
        .map_err(|e| std::io::Error::other(e.message().to_string()))
}
