//! The library folder: listing it for the sidebar, searching it, importing
//! files from elsewhere, copying images, and moving the whole library
//! (ARCHITECTURE.md section 5).

use std::collections::BTreeMap;
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Serialize;

use crate::error::{CmdResult, CommandError};
use crate::files::{free_path, is_document, is_hidden};

const SEARCH_MAX_HITS: usize = 200;
const SEARCH_MAX_FILE: u64 = 5 * 1024 * 1024;
const SEARCH_HITS_PER_FILE: usize = 3;
const TITLE_CHARS: usize = 80;

/// Resolves `path` and checks it lies inside `root`. The path may name a
/// file that doesn't exist yet, as long as its folder does.
pub fn inside(root: &Path, path: &Path) -> CmdResult<PathBuf> {
    let outside = || CommandError::OutsideLibrary("That file is outside the library.".into());
    let root = root.canonicalize().map_err(|_| outside())?;
    let resolved = match path.canonicalize() {
        Ok(p) => p,
        Err(_) => {
            let parent = path.parent().ok_or_else(outside)?;
            let name = path.file_name().ok_or_else(outside)?;
            parent.canonicalize().map_err(|_| outside())?.join(name)
        }
    };
    if resolved.starts_with(&root) {
        Ok(resolved)
    } else {
        Err(outside())
    }
}

/// A path a document window may open and save: anything inside the
/// library, or a Markdown file inside `memory`, the app data folder's
/// writing-memory folder (section 11). Everything else is refused.
pub fn document_path(root: &Path, memory: &Path, path: &Path) -> CmdResult<PathBuf> {
    inside(root, path).or_else(|e| {
        let is_md = path
            .extension()
            .and_then(|x| x.to_str())
            .is_some_and(|x| x.eq_ignore_ascii_case("md"));
        if is_md {
            if let Ok(p) = inside(memory, path) {
                return Ok(p);
            }
        }
        Err(e)
    })
}

// Listing ---------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderEntry {
    pub name: String,
    pub path: String,
    pub folders: Vec<FolderEntry>,
    pub documents: Vec<DocumentEntry>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentEntry {
    pub name: String,
    pub path: String,
    /// The document's first line, without Markdown markers.
    pub title: String,
    /// Modification time in milliseconds since the Unix epoch.
    pub modified: u64,
}

/// The library as a tree: folders by name, then documents newest first.
/// Hidden entries are skipped, and so are folders that hold files but no
/// documents (an `images` folder, say). Empty folders are kept so a folder
/// the writer just made shows up.
pub fn list(root: &Path) -> CmdResult<FolderEntry> {
    Ok(list_folder(root, true)?.unwrap_or_else(|| FolderEntry {
        name: name_of(root),
        path: root.to_string_lossy().into_owned(),
        folders: Vec::new(),
        documents: Vec::new(),
    }))
}

fn name_of(p: &Path) -> String {
    p.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default()
}

fn list_folder(dir: &Path, is_root: bool) -> CmdResult<Option<FolderEntry>> {
    let mut folders = Vec::new();
    let mut documents = Vec::new();
    let mut other_files = false;
    for entry in fs::read_dir(dir)?.flatten() {
        let path = entry.path();
        if is_hidden(&path) {
            continue;
        }
        let Ok(ft) = entry.file_type() else { continue };
        if ft.is_dir() {
            if let Some(f) = list_folder(&path, false)? {
                folders.push(f);
            }
        } else if ft.is_file() && is_document(&path) {
            let modified = entry
                .metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            documents.push(DocumentEntry {
                name: name_of(&path),
                title: title_of(&path),
                path: path.to_string_lossy().into_owned(),
                modified,
            });
        } else {
            other_files = true;
        }
    }
    if !is_root && folders.is_empty() && documents.is_empty() && other_files {
        return Ok(None);
    }
    folders.sort_by_key(|f| f.name.to_lowercase());
    documents.sort_by(|a, b| b.modified.cmp(&a.modified).then(a.name.cmp(&b.name)));
    Ok(Some(FolderEntry {
        name: name_of(dir),
        path: dir.to_string_lossy().into_owned(),
        folders,
        documents,
    }))
}

/// The first line with text, skipping front matter and Markdown markers.
pub fn title_of(path: &Path) -> String {
    let mut buf = Vec::with_capacity(4096);
    if let Ok(f) = fs::File::open(path) {
        let _ = f.take(4096).read_to_end(&mut buf);
    }
    let text = String::from_utf8_lossy(&buf);
    let mut lines = text.lines();
    let mut in_front_matter = false;
    let mut first = true;
    for line in lines.by_ref() {
        let t = line.trim();
        if first && t == "---" {
            in_front_matter = true;
            first = false;
            continue;
        }
        first = false;
        if in_front_matter {
            if t == "---" || t == "..." {
                in_front_matter = false;
            }
            continue;
        }
        let cleaned = t
            .trim_start_matches('#')
            .trim_start_matches('>')
            .trim()
            .replace("**", "")
            .replace('`', "");
        if !cleaned.is_empty() {
            return cleaned.chars().take(TITLE_CHARS).collect();
        }
    }
    String::new()
}

// Search ------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum SearchEvent {
    /// `line` and `lineNumber` are absent for a match on the file name.
    Hit {
        path: String,
        name: String,
        title: String,
        line: Option<String>,
        line_number: Option<u32>,
    },
    Done {
        truncated: bool,
    },
}

/// Every document under `root`, skipping hidden folders.
pub fn documents(root: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        let mut entries: Vec<_> = entries.flatten().collect();
        entries.sort_by_key(|e| e.file_name());
        for entry in entries {
            let path = entry.path();
            if is_hidden(&path) {
                continue;
            }
            match entry.file_type() {
                Ok(ft) if ft.is_dir() => stack.push(path),
                Ok(ft) if ft.is_file() && is_document(&path) => out.push(path),
                _ => {}
            }
        }
    }
    out
}

/// Searches file names, then contents, case-insensitively. Calls `emit` as
/// hits are found and stops early when `cancelled` returns true.
pub fn search(
    root: &Path,
    query: &str,
    cancelled: &dyn Fn() -> bool,
    emit: &mut dyn FnMut(SearchEvent),
) {
    let needle = query.trim().to_lowercase();
    if needle.is_empty() {
        emit(SearchEvent::Done { truncated: false });
        return;
    }
    let docs = documents(root);
    let mut hits = 0;
    for path in &docs {
        if cancelled() {
            return;
        }
        let name = name_of(path);
        if name.to_lowercase().contains(&needle) {
            emit(SearchEvent::Hit {
                path: path.to_string_lossy().into_owned(),
                title: title_of(path),
                name,
                line: None,
                line_number: None,
            });
            hits += 1;
            if hits >= SEARCH_MAX_HITS {
                emit(SearchEvent::Done { truncated: true });
                return;
            }
        }
    }
    for path in &docs {
        if cancelled() {
            return;
        }
        if fs::metadata(path)
            .map(|m| m.len() > SEARCH_MAX_FILE)
            .unwrap_or(true)
        {
            continue;
        }
        let Ok(bytes) = fs::read(path) else { continue };
        let text = String::from_utf8_lossy(&bytes);
        let mut in_file = 0;
        let mut title: Option<String> = None;
        for (i, line) in text.lines().enumerate() {
            let lower = line.to_lowercase();
            let Some(at) = lower.find(&needle) else {
                continue;
            };
            let title = title.get_or_insert_with(|| title_of(path)).clone();
            emit(SearchEvent::Hit {
                path: path.to_string_lossy().into_owned(),
                name: name_of(path),
                title,
                line: Some(context(line, &lower, at)),
                line_number: Some(i as u32 + 1),
            });
            hits += 1;
            in_file += 1;
            if hits >= SEARCH_MAX_HITS {
                emit(SearchEvent::Done { truncated: true });
                return;
            }
            if in_file >= SEARCH_HITS_PER_FILE {
                break;
            }
        }
    }
    emit(SearchEvent::Done { truncated: false });
}

/// About 120 characters of `line` around the match at byte `at` of `lower`.
fn context(line: &str, lower: &str, at: usize) -> String {
    let line = line.trim_end();
    if line.chars().count() <= 120 {
        return line.trim().to_string();
    }
    // Lowercasing can change byte lengths outside ASCII; fall back to the start.
    let at = if lower.len() == line.len() { at } else { 0 };
    let start_char = line
        .char_indices()
        .take_while(|(i, _)| *i < at)
        .count()
        .saturating_sub(40);
    let snippet: String = line.chars().skip(start_char).take(120).collect();
    let mut s = snippet.trim().to_string();
    if start_char > 0 {
        s.insert(0, '…');
    }
    s.push('…');
    s
}

// Import --------------------------------------------------------------------------

/// Relative image paths a Markdown file links to with `![alt](path)`.
pub fn relative_images(markdown: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = markdown;
    while let Some(i) = rest.find("![") {
        rest = &rest[i + 2..];
        let Some(close) = rest.find("](") else { break };
        // Alt text can't span a blank line; a stray `![` shouldn't swallow the file.
        if rest[..close].contains("\n\n") {
            continue;
        }
        let after = &rest[close + 2..];
        let target = if let Some(stripped) = after.strip_prefix('<') {
            stripped.split('>').next().unwrap_or("")
        } else {
            let end = after
                .find(|c: char| c == ')' || c.is_whitespace())
                .unwrap_or(after.len());
            &after[..end]
        };
        let target = target.split(['#', '?']).next().unwrap_or("");
        if is_relative_link(target) {
            out.push(percent_decode(target));
        }
        rest = after;
    }
    out.sort();
    out.dedup();
    out
}

fn is_relative_link(target: &str) -> bool {
    !target.is_empty()
        && !target.contains("://")
        && !target.starts_with('/')
        && !target.starts_with("data:")
        && !target.starts_with("mailto:")
        && Path::new(target)
            .components()
            .all(|c| matches!(c, Component::Normal(_) | Component::CurDir))
}

fn percent_decode(s: &str) -> String {
    let hex = |b: u8| (b as char).to_digit(16).map(|d| d as u8);
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(h), Some(l)) = (hex(bytes[i + 1]), hex(bytes[i + 2])) {
                out.push(h * 16 + l);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| s.to_string())
}

/// Copies documents from elsewhere into `folder`, with the images they link
/// to by relative paths below their own folder. Originals are never
/// touched, and an image already present in the library is not replaced.
/// Returns the paths of the copies.
pub fn import(paths: &[PathBuf], folder: &Path) -> CmdResult<Vec<PathBuf>> {
    let mut out = Vec::new();
    for src in paths {
        if !src.is_file() || !is_document(src) {
            continue;
        }
        let stem = src
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("Imported");
        let ext = src
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("md")
            .to_lowercase();
        let dst = free_path(folder, stem, &ext, None);
        fs::copy(src, &dst)?;
        if let (Ok(text), Some(src_dir)) = (fs::read_to_string(src), src.parent()) {
            for rel in relative_images(&text) {
                let from = src_dir.join(&rel);
                let to = folder.join(&rel);
                if from.is_file() && !to.exists() {
                    if let Some(parent) = to.parent() {
                        fs::create_dir_all(parent)?;
                    }
                    fs::copy(&from, &to)?;
                }
            }
        }
        out.push(dst);
    }
    Ok(out)
}

/// Copies a pasted or dropped image into `images/` next to the document and
/// returns the relative path to link to. Spaces become dashes so the link
/// works without escaping.
pub fn copy_image(doc: &Path, src: &Path) -> CmdResult<String> {
    if !src.is_file() {
        return Err(CommandError::NotFound("The image no longer exists.".into()));
    }
    let folder = doc
        .parent()
        .ok_or_else(|| CommandError::Invalid("No folder.".into()))?
        .join("images");
    fs::create_dir_all(&folder)?;
    let stem = src
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("image")
        .replace(' ', "-");
    let ext = src
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("png")
        .to_lowercase();
    let dst = free_path(&folder, &stem, &ext, None);
    fs::copy(src, &dst)?;
    Ok(format!("images/{}", name_of(&dst)))
}

fn folder_name(name: &str) -> CmdResult<&str> {
    let name = name.trim();
    if name.is_empty() || name.starts_with('.') || name.contains('/') || name.contains(':') {
        return Err(CommandError::Invalid(
            "A folder name can't be empty, start with a dot, or contain / or :.".into(),
        ));
    }
    Ok(name)
}

/// Creates a subfolder of `parent`.
pub fn create_folder(parent: &Path, name: &str) -> CmdResult<PathBuf> {
    let path = parent.join(folder_name(name)?);
    if path.exists() {
        return Err(CommandError::Exists(format!(
            "There's already a folder called “{}” here.",
            name_of(&path)
        )));
    }
    fs::create_dir(&path)?;
    Ok(path)
}

/// Renames the folder at `path` to `name`, keeping it where it is, and moves
/// the feedback of every document inside so it follows them. Returns the
/// new path, which equals `path` when the name didn't change.
pub fn rename_folder(feedback_dir: &Path, path: &Path, name: &str) -> CmdResult<PathBuf> {
    let name = folder_name(name)?;
    let parent = path
        .parent()
        .ok_or_else(|| CommandError::Invalid("That folder can't be renamed.".into()))?;
    let to = parent.join(name);
    if to == path {
        return Ok(to);
    }
    // On macOS's usual file system a change of case names the same folder.
    let same = |a: &Path, b: &Path| {
        use std::os::unix::fs::MetadataExt;
        matches!((fs::metadata(a), fs::metadata(b)), (Ok(x), Ok(y)) if x.dev() == y.dev() && x.ino() == y.ino())
    };
    if to.exists() && !same(path, &to) {
        return Err(CommandError::Exists(format!(
            "There's already a folder called “{name}” here."
        )));
    }
    relocate_folder(feedback_dir, path, &to)?;
    Ok(to)
}

/// Moves the folder at `path` into `folder`, keeping its name. Refuses to
/// put a folder inside itself or over a folder of the same name. Returns
/// the new path, which equals `path` when it is already in `folder`.
pub fn move_folder(feedback_dir: &Path, path: &Path, folder: &Path) -> CmdResult<PathBuf> {
    let name = path
        .file_name()
        .ok_or_else(|| CommandError::Invalid("That folder can't be moved.".into()))?;
    let to = folder.join(name);
    if to == path {
        return Ok(to);
    }
    if folder.starts_with(path) {
        return Err(CommandError::Invalid(
            "A folder can't go inside itself.".into(),
        ));
    }
    if to.exists() {
        return Err(CommandError::Exists(format!(
            "There's already a folder called “{}” there.",
            name.to_string_lossy()
        )));
    }
    relocate_folder(feedback_dir, path, &to)?;
    Ok(to)
}

/// Renames `from` to `to` on disk and moves the feedback of every document
/// inside so it follows them.
fn relocate_folder(feedback_dir: &Path, from: &Path, to: &Path) -> CmdResult<()> {
    let docs = documents(from);
    fs::rename(from, to)?;
    for doc in docs {
        if let Ok(rel) = doc.strip_prefix(from) {
            if let Err(e) = crate::files::move_feedback(feedback_dir, &doc, &to.join(rel)) {
                eprintln!("Still: couldn't move feedback: {e}");
            }
        }
    }
    Ok(())
}

/// `path` with its leading `from` replaced by `to`, when `path` is `from`
/// or lies inside it. A folder `from` doesn't match a sibling that only
/// shares its name's start (`Notes` and `Notes 2`).
pub fn rebase(path: &str, from: &str, to: &str) -> Option<String> {
    if path == from {
        return Some(to.to_string());
    }
    let rest = path.strip_prefix(from)?;
    rest.starts_with('/').then(|| format!("{to}{rest}"))
}

// Moving the library ------------------------------------------------------------

/// Copies the library from `old` into `new` (which may exist but must not
/// hold any of the same names), then checks every copied file against its
/// original. The caller removes `old` only when this succeeds.
pub fn copy_library(old: &Path, new: &Path) -> CmdResult<()> {
    let old_c = old.canonicalize()?;
    if let Some(parent) = new.parent() {
        fs::create_dir_all(parent)?;
    }
    let new_c = match new.canonicalize() {
        Ok(p) => p,
        Err(_) => new
            .parent()
            .and_then(|p| p.canonicalize().ok())
            .map(|p| p.join(new.file_name().unwrap_or_default()))
            .unwrap_or_else(|| new.to_path_buf()),
    };
    if new_c.starts_with(&old_c) || old_c.starts_with(&new_c) {
        return Err(CommandError::Invalid(
            "The new folder can't be inside the library, or hold it.".into(),
        ));
    }
    fs::create_dir_all(&new_c)?;
    for entry in fs::read_dir(&old_c)?.flatten() {
        if new_c.join(entry.file_name()).exists() {
            return Err(CommandError::Exists(format!(
                "The new folder already has “{}”. Choose an empty folder.",
                entry.file_name().to_string_lossy()
            )));
        }
    }
    let files = copy_tree(&old_c, &new_c)?;
    for (from, to) in files {
        if fs::read(&from)? != fs::read(&to)? {
            return Err(CommandError::Io(format!(
                "The copy of “{}” doesn't match the original; the library was not moved.",
                from.display()
            )));
        }
    }
    Ok(())
}

fn copy_tree(from: &Path, to: &Path) -> std::io::Result<BTreeMap<PathBuf, PathBuf>> {
    let mut copied = BTreeMap::new();
    for entry in fs::read_dir(from)?.flatten() {
        let src = entry.path();
        let dst = to.join(entry.file_name());
        let ft = entry.file_type()?;
        if ft.is_dir() {
            fs::create_dir_all(&dst)?;
            copied.extend(copy_tree(&src, &dst)?);
        } else if ft.is_file() {
            fs::copy(&src, &dst)?;
            copied.insert(src, dst);
        } else if ft.is_symlink() {
            #[cfg(unix)]
            std::os::unix::fs::symlink(fs::read_link(&src)?, &dst)?;
        }
    }
    Ok(copied)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tempdir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("writer-lib-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir.canonicalize().unwrap()
    }

    #[test]
    fn inside_refuses_paths_that_escape_the_library() {
        let root = tempdir("inside");
        fs::create_dir_all(root.join("lib/sub")).unwrap();
        fs::write(root.join("secret.md"), "").unwrap();
        let lib = root.join("lib");
        assert!(inside(&lib, &lib.join("sub/new.md")).is_ok());
        assert!(inside(&lib, &lib.join("sub/../../secret.md")).is_err());
        assert!(inside(&lib, &root.join("secret.md")).is_err());
        assert!(inside(&lib, &lib.join("missing/new.md")).is_err());
    }

    #[test]
    fn document_windows_may_also_open_markdown_in_the_memory_folder() {
        let root = tempdir("docpath");
        let lib = root.join("lib");
        let memory = root.join("data/memory");
        fs::create_dir_all(&lib).unwrap();
        fs::create_dir_all(memory.join("personal")).unwrap();
        fs::write(root.join("data/settings.json"), "{}").unwrap();
        fs::write(memory.join("personal/style.md"), "").unwrap();
        fs::write(memory.join("notes.txt"), "").unwrap();
        let ok = |p: PathBuf| document_path(&lib, &memory, &p).is_ok();
        assert!(ok(lib.join("a.md")));
        assert!(ok(memory.join("personal/style.md")));
        assert!(!ok(memory.join("notes.txt")));
        assert!(!ok(root.join("data/settings.json")));
        assert!(!ok(memory.join("../settings.json")));
        assert!(!ok(memory.join("personal/../../settings.md")));
    }

    #[test]
    fn list_shows_documents_newest_first_and_hides_image_folders() {
        let root = tempdir("list");
        fs::create_dir_all(root.join("Project/images")).unwrap();
        fs::create_dir_all(root.join("Empty")).unwrap();
        fs::create_dir_all(root.join(".git")).unwrap();
        fs::write(root.join("Project/images/a.png"), "x").unwrap();
        fs::write(root.join("old.md"), "---\ntitle: x\n---\n\n# Old one\n").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        fs::write(root.join("new.txt"), "New one").unwrap();
        fs::write(root.join("photo.jpg"), "x").unwrap();
        let tree = list(&root).unwrap();
        let docs: Vec<_> = tree.documents.iter().map(|d| d.name.as_str()).collect();
        assert_eq!(docs, ["new.txt", "old.md"]);
        assert_eq!(tree.documents[1].title, "Old one");
        let folders: Vec<_> = tree.folders.iter().map(|f| f.name.as_str()).collect();
        assert_eq!(folders, ["Empty", "Project"]);
        assert!(tree.folders[1].folders.is_empty());
    }

    #[test]
    fn search_puts_name_matches_first_and_skips_hidden_folders() {
        let root = tempdir("search");
        fs::create_dir_all(root.join(".trash")).unwrap();
        fs::write(root.join("Apples.md"), "nothing here").unwrap();
        fs::write(root.join("b.md"), "line one\nI like APPLES a lot\n").unwrap();
        fs::write(root.join(".trash/apples.md"), "apples").unwrap();
        let mut events = Vec::new();
        search(&root, "apples", &|| false, &mut |e| events.push(e));
        let summary: Vec<String> = events
            .iter()
            .map(|e| match e {
                SearchEvent::Hit {
                    name, line_number, ..
                } => format!("{name}:{line_number:?}"),
                SearchEvent::Done { truncated } => format!("done:{truncated}"),
            })
            .collect();
        assert_eq!(summary, ["Apples.md:None", "b.md:Some(2)", "done:false"]);
    }

    #[test]
    fn relative_images_ignores_urls_absolute_paths_and_parent_folders() {
        let md = "![a](images/a.png) ![b](<my pic.jpg> \"t\") ![c](https://x/c.png)\n\
                  ![d](/abs/d.png) ![e](../e.png) ![f](images/my%20f.png#x)";
        assert_eq!(
            relative_images(md),
            ["images/a.png", "images/my f.png", "my pic.jpg"]
        );
    }

    #[test]
    fn import_copies_documents_and_their_images_without_touching_originals() {
        let root = tempdir("import");
        let outside = root.join("outside");
        let lib = root.join("lib");
        fs::create_dir_all(outside.join("images")).unwrap();
        fs::create_dir_all(&lib).unwrap();
        fs::write(outside.join("images/p.png"), "png").unwrap();
        fs::write(outside.join("Essay.md"), "![p](images/p.png)").unwrap();
        fs::write(lib.join("Essay.md"), "already here").unwrap();
        let out = import(&[outside.join("Essay.md")], &lib).unwrap();
        assert_eq!(out, [lib.join("Essay-2.md")]);
        assert_eq!(fs::read_to_string(lib.join("images/p.png")).unwrap(), "png");
        assert_eq!(
            fs::read_to_string(lib.join("Essay.md")).unwrap(),
            "already here"
        );
        assert!(outside.join("Essay.md").exists());
    }

    #[test]
    fn rename_folder_carries_nested_feedback_and_refuses_taken_names() {
        let root = tempdir("rename");
        let fb = root.join("feedback");
        let lib = root.join("lib");
        fs::create_dir_all(lib.join("Notes/Deep")).unwrap();
        fs::create_dir_all(lib.join("Notes 2")).unwrap();
        fs::create_dir_all(&fb).unwrap();
        let deep = lib.join("Notes/Deep/a.md");
        fs::write(&deep, "a").unwrap();
        let json = serde_json::json!({ "path": deep.to_string_lossy(), "notes": [] });
        fs::write(crate::files::feedback_path(&fb, &deep), json.to_string()).unwrap();

        assert!(matches!(
            rename_folder(&fb, &lib.join("Notes"), "Notes 2"),
            Err(CommandError::Exists(_))
        ));
        assert!(rename_folder(&fb, &lib.join("Notes"), "a/b").is_err());

        let to = rename_folder(&fb, &lib.join("Notes"), " Drafts ").unwrap();
        assert_eq!(to, lib.join("Drafts"));
        let moved = lib.join("Drafts/Deep/a.md");
        assert_eq!(fs::read_to_string(&moved).unwrap(), "a");
        assert!(lib.join("Notes 2").is_dir());
        assert!(!crate::files::feedback_path(&fb, &deep).exists());
        assert!(crate::files::feedback_path(&fb, &moved).exists());
    }

    #[test]
    fn move_folder_refuses_itself_and_taken_names_and_carries_feedback() {
        let root = tempdir("movefolder");
        let fb = root.join("feedback");
        let lib = root.join("lib");
        fs::create_dir_all(lib.join("Novel/Chapters")).unwrap();
        fs::create_dir_all(lib.join("Archive/Chapters")).unwrap();
        fs::create_dir_all(lib.join("Old")).unwrap();
        fs::create_dir_all(&fb).unwrap();
        let page = lib.join("Novel/Chapters/one.md");
        fs::write(&page, "one").unwrap();
        let json = serde_json::json!({ "path": page.to_string_lossy(), "notes": [] });
        fs::write(crate::files::feedback_path(&fb, &page), json.to_string()).unwrap();

        let novel = lib.join("Novel");
        assert!(move_folder(&fb, &novel, &novel).is_err());
        assert!(move_folder(&fb, &novel, &lib.join("Novel/Chapters")).is_err());
        assert!(matches!(
            move_folder(&fb, &lib.join("Novel/Chapters"), &lib.join("Archive")),
            Err(CommandError::Exists(_))
        ));
        assert_eq!(move_folder(&fb, &novel, &lib).unwrap(), novel);

        let to = move_folder(&fb, &novel, &lib.join("Old")).unwrap();
        assert_eq!(to, lib.join("Old/Novel"));
        let moved = lib.join("Old/Novel/Chapters/one.md");
        assert_eq!(fs::read_to_string(&moved).unwrap(), "one");
        assert!(!novel.exists());
        assert!(crate::files::feedback_path(&fb, &moved).exists());
    }

    #[test]
    fn rebase_matches_the_folder_and_what_is_inside_it_only() {
        assert_eq!(
            rebase("/l/Notes", "/l/Notes", "/l/D").as_deref(),
            Some("/l/D")
        );
        assert_eq!(
            rebase("/l/Notes/x/a.md", "/l/Notes", "/l/D").as_deref(),
            Some("/l/D/x/a.md")
        );
        assert_eq!(rebase("/l/Notes 2/a.md", "/l/Notes", "/l/D"), None);
        assert_eq!(rebase("/l/Notes.md", "/l/Notes", "/l/D"), None);
    }

    #[test]
    fn copy_library_refuses_collisions_and_nesting() {
        let root = tempdir("move");
        let old = root.join("Still");
        fs::create_dir_all(old.join("sub")).unwrap();
        fs::write(old.join("sub/a.md"), "a").unwrap();
        assert!(copy_library(&old, &old.join("inner")).is_err());
        let taken = root.join("Taken");
        fs::create_dir_all(taken.join("sub")).unwrap();
        assert!(matches!(
            copy_library(&old, &taken),
            Err(CommandError::Exists(_))
        ));
        let new = root.join("iCloud/Still");
        copy_library(&old, &new).unwrap();
        assert_eq!(fs::read_to_string(new.join("sub/a.md")).unwrap(), "a");
    }
}
