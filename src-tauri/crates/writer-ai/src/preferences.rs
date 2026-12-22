//! Learning from decisions (section 11). Every decision is a line in
//! `preferences/events.jsonl` with no document text, never sent to a model.
//! A reviewer's confidence threshold for a kind rises with dismissals.

use std::collections::BTreeMap;
use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::util::{fnv1a64, now_ms, write_atomic};
use crate::Result;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DecisionEntry {
    /// A reviewer id, or "edit" for a proposed edit's change kind.
    pub reviewer: String,
    pub kind: String,
    /// helpful, dismiss, never, accept, reject, remembered or later.
    pub decision: String,
    /// A hash of the document's path, so rules can count documents.
    pub doc: String,
    pub at: u64,
}

/// An entry from the frontend; Rust adds the document hash and the time.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewEntry {
    pub reviewer: String,
    pub kind: String,
    pub decision: String,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Threshold {
    pub reviewer: String,
    pub kind: String,
    pub base: f64,
    pub current: f64,
}

pub fn doc_hash(doc: &str) -> String {
    format!("{:016x}", fnv1a64(doc.as_bytes()))
}

/// Confidence needed above `base` with these card decisions (oldest first):
/// over the last 20, each dismissal beyond 60% of them adds 0.05, up to
/// 0.95. "Never" shuts the kind off until the threshold is reset.
pub fn threshold(base: f64, decisions: &[&str]) -> f64 {
    if decisions.contains(&"never") {
        return 1.01;
    }
    let window = &decisions[decisions.len().saturating_sub(20)..];
    let dismissed = window.iter().filter(|d| **d == "dismiss").count();
    let allowed = (window.len() as f64 * 0.6).floor() as usize;
    let raised = base + 0.05 * dismissed.saturating_sub(allowed) as f64;
    if raised > base {
        raised.min(0.95).max(base)
    } else {
        base
    }
}

pub struct Preferences {
    dir: PathBuf,
    lock: Mutex<()>,
}

impl Preferences {
    pub fn new(dir: PathBuf) -> Preferences {
        Preferences {
            dir,
            lock: Mutex::new(()),
        }
    }

    fn log(&self) -> PathBuf {
        self.dir.join("events.jsonl")
    }

    fn resets_file(&self) -> PathBuf {
        self.dir.join("resets.json")
    }

    pub fn append(&self, entries: &[DecisionEntry]) -> Result<()> {
        let _guard = self.lock.lock().unwrap();
        std::fs::create_dir_all(&self.dir)?;
        let mut f = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(self.log())?;
        for e in entries {
            writeln!(f, "{}", serde_json::to_string(e).unwrap_or_default())?;
        }
        Ok(())
    }

    pub fn entries(&self) -> Vec<DecisionEntry> {
        let _guard = self.lock.lock().unwrap();
        std::fs::read_to_string(self.log())
            .unwrap_or_default()
            .lines()
            .filter_map(|l| serde_json::from_str(l).ok())
            .collect()
    }

    fn resets(&self) -> BTreeMap<String, u64> {
        std::fs::read_to_string(self.resets_file())
            .ok()
            .and_then(|t| serde_json::from_str(&t).ok())
            .unwrap_or_default()
    }

    /// "Reset" in Settings: decisions before now stop counting for the kind.
    pub fn reset(&self, reviewer: &str, kind: &str) -> Result<()> {
        let _guard = self.lock.lock().unwrap();
        let mut resets = self.resets();
        resets.insert(format!("{reviewer}/{kind}"), now_ms());
        write_atomic(
            &self.resets_file(),
            &serde_json::to_vec(&resets).unwrap_or_default(),
        )?;
        Ok(())
    }

    /// Every threshold learned preferences have raised.
    pub fn thresholds(&self, bases: &BTreeMap<String, f64>) -> Vec<Threshold> {
        let resets = {
            let _guard = self.lock.lock().unwrap();
            self.resets()
        };
        let mut by_kind: BTreeMap<(String, String), Vec<String>> = BTreeMap::new();
        for e in self.entries() {
            let since = resets
                .get(&format!("{}/{}", e.reviewer, e.kind))
                .copied()
                .unwrap_or(0);
            if e.at >= since && matches!(e.decision.as_str(), "helpful" | "dismiss" | "never") {
                by_kind
                    .entry((e.reviewer, e.kind))
                    .or_default()
                    .push(e.decision);
            }
        }
        by_kind
            .into_iter()
            .filter_map(|((reviewer, kind), decisions)| {
                let base = *bases.get(&reviewer)?;
                let refs: Vec<&str> = decisions.iter().map(String::as_str).collect();
                let current = threshold(base, &refs);
                (current > base).then_some(Threshold {
                    reviewer,
                    kind,
                    base,
                    current,
                })
            })
            .collect()
    }

    /// The confidence a comment needs, after learned preferences.
    pub fn min_confidence(
        &self,
        thresholds: &[Threshold],
        reviewer: &str,
        kind: &str,
        base: f64,
    ) -> f64 {
        thresholds
            .iter()
            .find(|t| t.reviewer == reviewer && t.kind == kind)
            .map_or(base, |t| t.current)
    }
}

/// A line for reviewer prompts naming the kinds the writer mostly dismisses.
pub fn prompt_note(thresholds: &[Threshold], reviewer: &str) -> String {
    let kinds: Vec<&str> = thresholds
        .iter()
        .filter(|t| t.reviewer == reviewer && t.current <= 1.0)
        .map(|t| t.kind.as_str())
        .collect();
    if kinds.is_empty() {
        String::new()
    } else {
        format!(
            "The writer has dismissed most comments of these kinds; raise only a clear case: {}.",
            kinds.join(", ")
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dismissals_beyond_sixty_percent_raise_the_threshold() {
        assert_eq!(threshold(0.7, &[]), 0.7);
        // 3 of 3 dismissed: 1 allowed, 2 beyond.
        assert!((threshold(0.7, &["dismiss"; 3]) - 0.8).abs() < 1e-9);
        // 6 of 10 dismissed is exactly 60%: no change.
        let mut ten = vec!["dismiss"; 6];
        ten.extend(["helpful"; 4]);
        assert_eq!(threshold(0.7, &ten), 0.7);
        // Twenty dismissals cap at 0.95.
        assert_eq!(threshold(0.7, &["dismiss"; 20]), 0.95);
        // Helpful cards ease it back as they push dismissals out of the window.
        let mut eased = vec!["dismiss"; 20];
        eased.extend(["helpful"; 12]);
        assert_eq!(threshold(0.7, &eased), 0.7);
        assert!(threshold(0.7, &["helpful", "never"]) > 1.0);
    }

    #[test]
    fn thresholds_come_from_the_log_and_reset_forgets_it() {
        let dir = std::env::temp_dir().join(format!("writer-ai-prefs-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let prefs = Preferences::new(dir);
        let entry = |kind: &str, decision: &str| DecisionEntry {
            reviewer: "claims".into(),
            kind: kind.into(),
            decision: decision.into(),
            doc: doc_hash("/a.md"),
            at: now_ms() - 1,
        };
        prefs
            .append(&[
                entry("statistic", "dismiss"),
                entry("statistic", "dismiss"),
                entry("causal", "helpful"),
            ])
            .unwrap();
        let bases = BTreeMap::from([("claims".to_string(), 0.7)]);
        let t = prefs.thresholds(&bases);
        assert_eq!(t.len(), 1);
        assert_eq!((t[0].kind.as_str(), t[0].base), ("statistic", 0.7));
        // 2 of 2 dismissed: 1 allowed, 1 beyond.
        assert!((t[0].current - 0.75).abs() < 1e-9);
        assert!(prompt_note(&t, "claims").contains("statistic"));
        prefs.reset("claims", "statistic").unwrap();
        assert!(prefs.thresholds(&bases).is_empty());
        assert_eq!(prefs.entries().len(), 3);
    }
}
