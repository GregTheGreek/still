//! Reading and writing single documents: atomic saves, conflict detection,
//! names taken from a document's first line, and the feedback file that
//! follows a document when Writer renames or moves it (ARCHITECTURE.md
//! sections 5 and 9).

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::UNIX_EPOCH;

use serde::Serialize;

use crate::error::{CmdResult, CommandError};

/// File extensions the library shows and Writer opens.
pub const DOCUMENT_EXTENSIONS: [&str; 3] = ["md", "markdown", "txt"];

const MAX_NAME_CHARS: usize = 60;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentFile {
    pub path: String,
    pub text: String,
    /// Modification time in microseconds since the Unix epoch.
    pub mtime: u64,
    /// True when the file isn't valid UTF-8; `text` is then a lossy copy
    /// and the window must not save over the file.
    pub read_only: bool,
}

pub fn is_document(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| {
            DOCUMENT_EXTENSIONS
                .iter()
                .any(|d| d.eq_ignore_ascii_case(e))
        })
        .unwrap_or(false)
}

pub fn is_hidden(path: &Path) -> bool {
    path.file_name()
        .and_then(|n| n.to_str())
        .map(|n| n.starts_with('.'))
        .unwrap_or(false)
}

pub fn mtime_of(path: &Path) -> std::io::Result<u64> {
    let modified = fs::metadata(path)?.modified()?;
    Ok(modified
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_micros() as u64)
        .unwrap_or(0))
}

pub fn read_document(path: &Path) -> CmdResult<DocumentFile> {
    let bytes = fs::read(path)?;
    let mtime = mtime_of(path)?;
    let (text, read_only) = match String::from_utf8(bytes) {
        Ok(t) => (t, false),
        Err(e) => (String::from_utf8_lossy(e.as_bytes()).into_owned(), true),
    };
    Ok(DocumentFile {
        path: path.to_string_lossy().into_owned(),
        text,
        mtime,
        read_only,
    })
}

/// Writes `bytes` to a hidden temporary file in the same folder, flushes it
/// to disk and renames it over `path`, so a crash mid-save leaves the old
/// file intact.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let dir = path
        .parent()
        .ok_or_else(|| std::io::Error::other("the file has no folder"))?;
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("file");
    let tmp = dir.join(format!(
        ".{name}.writer-{}-{}.tmp",
        std::process::id(),
        COUNTER.fetch_add(1, Ordering::Relaxed)
    ));
    let result = (|| {
        let mut f = fs::File::create(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        drop(f);
        if let Ok(meta) = fs::metadata(path) {
            // Keep the original file's permissions.
            fs::set_permissions(&tmp, meta.permissions())?;
        }
        fs::rename(&tmp, path)?;
        if let Ok(d) = fs::File::open(dir) {
            let _ = d.sync_all();
        }
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

/// Saves `text` over `path`. With `expected_mtime`, fails with `Conflict`
/// when the file on disk has a different modification time, and with
/// `NotFound` when it is gone; without it the save always writes (used for
/// "Keep mine" and for saving a deleted file again).
pub fn save_document(path: &Path, text: &str, expected_mtime: Option<u64>) -> CmdResult<u64> {
    if let Some(expected) = expected_mtime {
        match mtime_of(path) {
            Ok(actual) if actual != expected => return Err(CommandError::Conflict),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                return Err(CommandError::NotFound(
                    "The file was deleted or moved away.".into(),
                ))
            }
            Err(e) => return Err(e.into()),
            Ok(_) => {}
        }
    }
    write_atomic(path, text.as_bytes())?;
    Ok(mtime_of(path)?)
}

/// A file name (without extension) taken from a document's first line: the
/// Markdown markers at its start are dropped, characters that macOS or other
/// tools reject are removed, and the result is cut to 60 characters.
pub fn name_from_first_line(line: &str) -> String {
    let mut s = line.trim();
    // Block markers: headings, quotes, list items, task boxes.
    loop {
        let before = s;
        s = s.trim_start_matches('#').trim_start();
        s = s.trim_start_matches('>').trim_start();
        for marker in ["- [ ] ", "- [x] ", "- [X] ", "- ", "* ", "+ "] {
            if let Some(rest) = s.strip_prefix(marker) {
                s = rest.trim_start();
            }
        }
        if s == before {
            break;
        }
    }
    let mut out = String::new();
    for c in s.chars() {
        match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '`' => {}
            c if c.is_control() => {}
            c => out.push(c),
        }
    }
    let out: String = out.trim().trim_start_matches('.').trim().to_string();
    let mut cut: String = out.chars().take(MAX_NAME_CHARS).collect();
    cut = cut.trim().to_string();
    if cut.is_empty() {
        "Untitled".to_string()
    } else {
        cut
    }
}

/// `folder/stem.ext`, or `stem-2.ext`, `stem-3.ext`… when that is taken.
/// `except` is the document being renamed, which may keep its own name.
pub fn free_path(folder: &Path, stem: &str, ext: &str, except: Option<&Path>) -> PathBuf {
    let same = |p: &Path| {
        except
            .map(|e| e.to_string_lossy().to_lowercase() == p.to_string_lossy().to_lowercase())
            .unwrap_or(false)
    };
    let mut n = 1;
    loop {
        let name = if n == 1 {
            format!("{stem}.{ext}")
        } else {
            format!("{stem}-{n}.{ext}")
        };
        let candidate = folder.join(name);
        if same(&candidate) || fs::symlink_metadata(&candidate).is_err() {
            return candidate;
        }
        n += 1;
    }
}

/// Creates an empty document in `folder`, named after `first_line`.
pub fn create_document(folder: &Path, first_line: &str) -> CmdResult<PathBuf> {
    if !folder.is_dir() {
        return Err(CommandError::NotFound(
            "That folder no longer exists.".into(),
        ));
    }
    let stem = name_from_first_line(first_line);
    loop {
        let path = free_path(folder, &stem, "md", None);
        // `create_new` closes the race with another window picking the same name.
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
        {
            Ok(_) => return Ok(path),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.into()),
        }
    }
}

/// Renames a document within its folder. `new_name` may come with or
/// without an extension; without one the old extension is kept. Fails with
/// `Exists` when another file has the name.
pub fn rename_document(path: &Path, new_name: &str) -> CmdResult<PathBuf> {
    let new_name = new_name.trim();
    if new_name.is_empty()
        || new_name.starts_with('.')
        || new_name.contains('/')
        || new_name.contains(':')
    {
        return Err(CommandError::Invalid(
            "A name can't be empty, start with a dot, or contain / or :.".into(),
        ));
    }
    let folder = path
        .parent()
        .ok_or_else(|| CommandError::Invalid("No folder.".into()))?;
    let with_ext = if is_document(Path::new(new_name)) {
        new_name.to_string()
    } else {
        let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("md");
        format!("{new_name}.{ext}")
    };
    let target = folder.join(with_ext);
    move_file(path, &target)?;
    Ok(target)
}

/// Gives an automatically named document the name its first line asks for,
/// adding `-2` and so on when the name is taken. Returns the path unchanged
/// when it already matches.
pub fn retitle_document(path: &Path, first_line: &str) -> CmdResult<PathBuf> {
    let folder = path
        .parent()
        .ok_or_else(|| CommandError::Invalid("No folder.".into()))?;
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("md");
    let stem = name_from_first_line(first_line);
    let target = free_path(folder, &stem, ext, Some(path));
    if target == path {
        return Ok(path.to_path_buf());
    }
    move_file(path, &target)?;
    Ok(target)
}

/// Moves a document into `folder`, keeping its name (or adding `-2`…).
pub fn move_document(path: &Path, folder: &Path) -> CmdResult<PathBuf> {
    if !folder.is_dir() {
        return Err(CommandError::NotFound(
            "That folder no longer exists.".into(),
        ));
    }
    if path.parent() == Some(folder) {
        return Ok(path.to_path_buf());
    }
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Untitled");
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("md");
    let target = free_path(folder, stem, ext, None);
    move_file(path, &target)?;
    Ok(target)
}

/// Renames `from` to `to`, refusing to replace another file. A change of
/// case only (`essay.md` to `Essay.md`) is allowed on case-insensitive disks.
fn move_file(from: &Path, to: &Path) -> CmdResult<()> {
    if !from.exists() {
        return Err(CommandError::NotFound(
            "The document no longer exists.".into(),
        ));
    }
    let case_only = from.to_string_lossy().to_lowercase() == to.to_string_lossy().to_lowercase();
    if !case_only && fs::symlink_metadata(to).is_ok() {
        return Err(CommandError::Exists(format!(
            "“{}” already exists.",
            to.file_name().and_then(|n| n.to_str()).unwrap_or("")
        )));
    }
    fs::rename(from, to)?;
    Ok(())
}

// Feedback files ------------------------------------------------------------

/// FNV-1a, 64 bits, over the path's UTF-8 bytes (section 9).
pub fn fnv1a64(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in bytes {
        h ^= *b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

/// `feedback/<16 lowercase hex digits>.json` for a document path.
pub fn feedback_path(feedback_dir: &Path, doc: &Path) -> PathBuf {
    let h = fnv1a64(doc.to_string_lossy().as_bytes());
    feedback_dir.join(format!("{h:016x}.json"))
}

/// Moves a document's feedback file to follow it to `to`, rewriting the
/// `path` field inside. Does nothing when the document has no feedback.
pub fn move_feedback(feedback_dir: &Path, from: &Path, to: &Path) -> std::io::Result<()> {
    let src = feedback_path(feedback_dir, from);
    let Ok(text) = fs::read_to_string(&src) else {
        return Ok(());
    };
    let dst = feedback_path(feedback_dir, to);
    let mut value: serde_json::Value =
        serde_json::from_str(&text).unwrap_or(serde_json::Value::Null);
    if let Some(obj) = value.as_object_mut() {
        obj.insert(
            "path".into(),
            serde_json::Value::String(to.to_string_lossy().into_owned()),
        );
        let out = serde_json::to_vec_pretty(&value).map_err(std::io::Error::other)?;
        write_atomic(&dst, &out)?;
        if src != dst {
            fs::remove_file(&src)?;
        }
    } else {
        fs::rename(&src, &dst)?;
    }
    Ok(())
}

/// The quotes of a feedback file, used to recognise a document renamed
/// outside Writer.
pub fn feedback_quotes(feedback_dir: &Path, doc: &Path) -> Vec<String> {
    let Ok(text) = fs::read_to_string(feedback_path(feedback_dir, doc)) else {
        return Vec::new();
    };
    let value: serde_json::Value = serde_json::from_str(&text).unwrap_or_default();
    value["items"]
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|i| i["quote"].as_str())
                .filter(|q| !q.is_empty())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tempdir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("writer-files-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn atomic_save_replaces_contents_and_leaves_no_temp_files() {
        let dir = tempdir("atomic");
        let p = dir.join("a.md");
        fs::write(&p, "old").unwrap();
        save_document(&p, "new text", None).unwrap();
        assert_eq!(fs::read_to_string(&p).unwrap(), "new text");
        let names: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(names, vec![std::ffi::OsString::from("a.md")]);
    }

    #[test]
    fn save_detects_a_change_made_since_the_expected_mtime() {
        let dir = tempdir("conflict");
        let p = dir.join("a.md");
        fs::write(&p, "one").unwrap();
        let first = mtime_of(&p).unwrap();
        let after_save = save_document(&p, "two", Some(first)).unwrap();
        // Another app writes; make sure its mtime differs from ours.
        std::thread::sleep(std::time::Duration::from_millis(20));
        fs::write(&p, "theirs").unwrap();
        assert!(matches!(
            save_document(&p, "mine", Some(after_save)),
            Err(CommandError::Conflict)
        ));
        assert_eq!(fs::read_to_string(&p).unwrap(), "theirs");
        // A deleted file is reported as gone, and isn't written back.
        fs::remove_file(&p).unwrap();
        assert!(matches!(
            save_document(&p, "mine", Some(after_save)),
            Err(CommandError::NotFound(_))
        ));
        assert!(!p.exists());
    }

    #[test]
    fn non_utf8_files_open_read_only() {
        let dir = tempdir("utf8");
        let p = dir.join("latin1.txt");
        fs::write(&p, [b'c', b'a', b'f', 0xE9]).unwrap();
        let doc = read_document(&p).unwrap();
        assert!(doc.read_only);
        assert_eq!(doc.text, "caf\u{FFFD}");
    }

    #[test]
    fn names_come_from_the_first_line() {
        assert_eq!(
            name_from_first_line("## A tale: of two/cities?"),
            "A tale of twocities"
        );
        assert_eq!(name_from_first_line("- [ ] **Buy** milk"), "Buy milk");
        assert_eq!(name_from_first_line("   "), "Untitled");
        assert_eq!(name_from_first_line("...hidden"), "hidden");
        let long = "é".repeat(80);
        assert_eq!(name_from_first_line(&long).chars().count(), 60);
    }

    #[test]
    fn free_names_add_a_counter_and_keep_the_renamed_file_its_own_name() {
        let dir = tempdir("free");
        assert_eq!(free_path(&dir, "Essay", "md", None), dir.join("Essay.md"));
        fs::write(dir.join("Essay.md"), "").unwrap();
        fs::write(dir.join("Essay-2.md"), "").unwrap();
        assert_eq!(free_path(&dir, "Essay", "md", None), dir.join("Essay-3.md"));
        let own = dir.join("Essay.md");
        assert_eq!(free_path(&dir, "Essay", "md", Some(&own)), own);
        let a = create_document(&dir, "# Essay").unwrap();
        assert_eq!(a, dir.join("Essay-3.md"));
    }

    #[test]
    fn rename_refuses_to_replace_another_file() {
        let dir = tempdir("rename");
        fs::write(dir.join("a.md"), "a").unwrap();
        fs::write(dir.join("b.md"), "b").unwrap();
        assert!(matches!(
            rename_document(&dir.join("a.md"), "b"),
            Err(CommandError::Exists(_))
        ));
        let c = rename_document(&dir.join("a.md"), "c").unwrap();
        assert_eq!(c, dir.join("c.md"));
        assert_eq!(fs::read_to_string(&c).unwrap(), "a");
        assert_eq!(fs::read_to_string(dir.join("b.md")).unwrap(), "b");
    }

    #[test]
    fn retitle_follows_the_first_line_without_taking_a_used_name() {
        let dir = tempdir("retitle");
        let p = create_document(&dir, "Draft").unwrap();
        fs::write(dir.join("Final.md"), "other").unwrap();
        let q = retitle_document(&p, "Final").unwrap();
        assert_eq!(q, dir.join("Final-2.md"));
        assert_eq!(retitle_document(&q, "Final").unwrap(), q);
    }

    #[test]
    fn feedback_moves_with_a_rename() {
        let dir = tempdir("feedback");
        let fb = dir.join("feedback");
        fs::create_dir_all(&fb).unwrap();
        let from = Path::new("/lib/a.md");
        let to = Path::new("/lib/sub/b.md");
        fs::write(
            feedback_path(&fb, from),
            r#"{"path":"/lib/a.md","items":[{"quote":"three times"}]}"#,
        )
        .unwrap();
        move_feedback(&fb, from, to).unwrap();
        assert!(!feedback_path(&fb, from).exists());
        let moved: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(feedback_path(&fb, to)).unwrap()).unwrap();
        assert_eq!(moved["path"], "/lib/sub/b.md");
        assert_eq!(feedback_quotes(&fb, to), vec!["three times".to_string()]);
    }

    #[test]
    fn fnv1a64_matches_the_reference_values() {
        assert_eq!(fnv1a64(b""), 0xcbf29ce484222325);
        assert_eq!(fnv1a64(b"a"), 0xaf63dc4c8601ec8c);
        assert_eq!(fnv1a64(b"foobar"), 0x85944171f73967e8);
    }
}
