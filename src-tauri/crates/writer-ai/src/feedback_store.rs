//! Margin cards on disk (section 9): `feedback/<fnv1a64 of the path>.json`
//! holding `{ path, items }`, the layout the app crate's rename and move
//! code follows. Untitled documents keep their cards in memory only.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::util::{fnv1a64, now_ms, parse_iso, write_atomic};
use crate::{Decision, Feedback, FeedbackStatus, Result};

/// Dismissed cards stay this long, so the same comment isn't raised again.
const KEEP_DISMISSED_MS: u64 = 90 * 24 * 3600 * 1000;

#[derive(Serialize, Deserialize)]
struct File {
    path: String,
    #[serde(default)]
    items: Vec<Feedback>,
}

pub struct FeedbackStore {
    dir: PathBuf,
    docs: Mutex<HashMap<String, Vec<Feedback>>>,
}

fn untitled(doc: &str) -> bool {
    doc.starts_with("untitled:")
}

impl FeedbackStore {
    pub fn new(dir: PathBuf) -> FeedbackStore {
        FeedbackStore {
            dir,
            docs: Mutex::new(HashMap::new()),
        }
    }

    fn file(&self, doc: &str) -> PathBuf {
        self.dir
            .join(format!("{:016x}.json", fnv1a64(doc.as_bytes())))
    }

    /// The file's cards, read fresh: the app crate may have moved the file
    /// with a rename since it was last read.
    fn load(&self, doc: &str) -> Vec<Feedback> {
        let Ok(text) = std::fs::read_to_string(self.file(doc)) else {
            return Vec::new();
        };
        let now = now_ms();
        serde_json::from_str::<File>(&text)
            .map(|f| f.items)
            .unwrap_or_default()
            .into_iter()
            .filter(|f| {
                f.status != FeedbackStatus::Dismissed
                    || parse_iso(&f.created)
                        .is_none_or(|t| now.saturating_sub(t) < KEEP_DISMISSED_MS)
            })
            .collect()
    }

    fn with<T>(&self, doc: &str, change: impl FnOnce(&mut Vec<Feedback>) -> T) -> Result<T> {
        let mut docs = self.docs.lock().unwrap();
        if untitled(doc) {
            return Ok(change(docs.entry(doc.to_string()).or_default()));
        }
        let mut items = self.load(doc);
        let out = change(&mut items);
        let file = File {
            path: doc.to_string(),
            items,
        };
        write_atomic(
            &self.file(doc),
            &serde_json::to_vec_pretty(&file).unwrap_or_default(),
        )?;
        Ok(out)
    }

    /// Every card of a document, dismissed ones included.
    pub fn all(&self, doc: &str) -> Vec<Feedback> {
        if untitled(doc) {
            return self
                .docs
                .lock()
                .unwrap()
                .get(doc)
                .cloned()
                .unwrap_or_default();
        }
        let _guard = self.docs.lock().unwrap();
        self.load(doc)
    }

    /// Cards the frontend shows: all but dismissed ones.
    pub fn list(&self, doc: &str) -> Vec<Feedback> {
        self.all(doc)
            .into_iter()
            .filter(|f| f.status != FeedbackStatus::Dismissed)
            .collect()
    }

    pub fn add(&self, doc: &str, new: &[Feedback]) -> Result<()> {
        self.with(doc, |items| items.extend_from_slice(new))
    }

    /// Replaces a card by id; false when it's gone.
    pub fn update(&self, doc: &str, card: &Feedback) -> Result<bool> {
        self.with(doc, |items| {
            match items.iter_mut().find(|f| f.id == card.id) {
                Some(f) => {
                    *f = card.clone();
                    true
                }
                None => false,
            }
        })
    }

    /// Applies the writer's decision; returns the card.
    pub fn decide(&self, doc: &str, id: &str, decision: Decision) -> Result<Option<Feedback>> {
        self.with(doc, |items| {
            let card = items.iter_mut().find(|f| f.id == id)?;
            card.status = match decision {
                Decision::Helpful => FeedbackStatus::Helpful,
                Decision::Dismiss | Decision::Never => FeedbackStatus::Dismissed,
            };
            Some(card.clone())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    pub fn card(id: &str, quote: &str) -> Feedback {
        Feedback {
            id: id.into(),
            reviewer: "claims".into(),
            kind: "statistic".into(),
            quote: quote.into(),
            before: String::new(),
            after: String::new(),
            comment: "Source?".into(),
            sources: vec![],
            confidence: 0.8,
            status: FeedbackStatus::Open,
            created: crate::util::iso(now_ms()),
        }
    }

    #[test]
    fn cards_persist_in_the_shared_layout_and_dismissed_ones_hide() {
        let dir = std::env::temp_dir().join(format!("writer-ai-fb-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let store = FeedbackStore::new(dir.clone());
        store
            .add("/lib/a.md", &[card("f1", "three"), card("f2", "four")])
            .unwrap();
        store.decide("/lib/a.md", "f2", Decision::Dismiss).unwrap();
        let again = FeedbackStore::new(dir.clone());
        assert_eq!(again.list("/lib/a.md").len(), 1);
        assert_eq!(again.all("/lib/a.md").len(), 2);
        // The file name is the app crate's: FNV-1a 64 of the path, 16 hex digits.
        let file = dir.join(format!("{:016x}.json", fnv1a64(b"/lib/a.md")));
        let saved: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap();
        assert_eq!(saved["path"], "/lib/a.md");
        assert_eq!(saved["items"][0]["quote"], "three");
        // Untitled documents never touch disk.
        store.add("untitled:w1", &[card("f3", "x")]).unwrap();
        assert_eq!(store.list("untitled:w1").len(), 1);
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
    }

    #[test]
    fn old_dismissed_cards_are_dropped() {
        let dir = std::env::temp_dir().join(format!("writer-ai-fb-old-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let store = FeedbackStore::new(dir);
        let mut old = card("f1", "x");
        old.status = FeedbackStatus::Dismissed;
        old.created = "2020-01-01T00:00:00Z".into();
        store.add("/a.md", &[old, card("f2", "y")]).unwrap();
        assert_eq!(store.all("/a.md").len(), 1);
    }
}
