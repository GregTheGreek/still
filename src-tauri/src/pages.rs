//! Pages with AI turned off (ARCHITECTURE.md section 7). AI is on for every
//! page while `ai.enabled` is on, except the pages listed here. The list is
//! Still's own state, `ai-off.json` in the app data folder, so the writer's
//! Markdown files stay plain. It follows renames, moves and the library's
//! move the same way feedback files do; untitled pages are kept in memory
//! until their first save.

use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::files::write_atomic;

#[derive(Default, Serialize, Deserialize)]
struct Stored {
    /// Absolute paths of documents with AI off.
    off: BTreeSet<String>,
}

pub struct AiOffPages {
    file: PathBuf,
    /// Saved paths and, in memory only, `untitled:` keys.
    off: Mutex<BTreeSet<String>>,
}

const UNTITLED: &str = "untitled:";

impl AiOffPages {
    pub fn load(data_dir: &Path) -> Self {
        let file = data_dir.join("ai-off.json");
        let stored: Stored = fs::read_to_string(&file)
            .ok()
            .and_then(|t| serde_json::from_str(&t).ok())
            .unwrap_or_default();
        AiOffPages {
            file,
            off: Mutex::new(stored.off),
        }
    }

    /// Whether AI may run for this document key.
    pub fn is_on(&self, doc: &str) -> bool {
        !self.off.lock().unwrap().contains(doc)
    }

    pub fn set(&self, doc: &str, on: bool) -> std::io::Result<()> {
        let mut off = self.off.lock().unwrap();
        let changed = if on {
            off.remove(doc)
        } else {
            off.insert(doc.to_string())
        };
        if changed && !doc.starts_with(UNTITLED) {
            self.save(&off)?;
        }
        Ok(())
    }

    /// A document or a folder moved from `from` to `to`: every page at or
    /// under `from` moves with it. A page sent to the Trash (`to` is `None`)
    /// keeps its entry, so it is still off if the writer puts it back.
    /// Also takes an untitled key to its first saved path.
    pub fn moved(&self, from: &str, to: &str) -> std::io::Result<()> {
        let mut off = self.off.lock().unwrap();
        let prefix = format!("{from}/");
        let hits: Vec<String> = off
            .iter()
            .filter(|p| *p == from || p.starts_with(&prefix))
            .cloned()
            .collect();
        if hits.is_empty() {
            return Ok(());
        }
        for p in hits {
            off.remove(&p);
            off.insert(format!("{to}{}", &p[from.len()..]));
        }
        self.save(&off)
    }

    fn save(&self, off: &BTreeSet<String>) -> std::io::Result<()> {
        let stored = Stored {
            off: off
                .iter()
                .filter(|p| !p.starts_with(UNTITLED))
                .cloned()
                .collect(),
        };
        if let Some(dir) = self.file.parent() {
            fs::create_dir_all(dir)?;
        }
        let text = serde_json::to_vec_pretty(&stored).map_err(std::io::Error::other)?;
        write_atomic(&self.file, &text)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tempdir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("writer-pages-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn off_pages_survive_a_reload_and_follow_moves_of_their_folder() {
        let dir = tempdir("moves");
        let pages = AiOffPages::load(&dir);
        pages.set("/lib/Drafts/Diary.md", false).unwrap();
        pages.set("/lib/Drafts.md", false).unwrap();
        // A folder named like the start of another page's name isn't its parent.
        pages.moved("/lib/Drafts", "/lib/Private").unwrap();
        let pages = AiOffPages::load(&dir);
        assert!(!pages.is_on("/lib/Private/Diary.md"));
        assert!(pages.is_on("/lib/Drafts/Diary.md"));
        assert!(!pages.is_on("/lib/Drafts.md"));
        pages.set("/lib/Drafts.md", true).unwrap();
        assert!(AiOffPages::load(&dir).is_on("/lib/Drafts.md"));
    }

    #[test]
    fn an_untitled_page_stays_off_after_its_first_save_and_is_never_written_untitled() {
        let dir = tempdir("untitled");
        let pages = AiOffPages::load(&dir);
        pages.set("untitled:main:1", false).unwrap();
        assert!(!AiOffPages::load(&dir)
            .off
            .lock()
            .unwrap()
            .contains("untitled:main:1"));
        pages.moved("untitled:main:1", "/lib/Note.md").unwrap();
        assert!(pages.is_on("untitled:main:1"));
        assert!(!AiOffPages::load(&dir).is_on("/lib/Note.md"));
    }
}
