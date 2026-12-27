//! Practice (ARCHITECTURE.md section 20): one active plan of writing
//! exercises, the session the writer is on, which sessions are complete and
//! which draft belongs to each. It is Still's own state, `practice.json` in
//! the app data folder. Drafts are ordinary documents in the library; this
//! file only points at them, so removing the plan leaves every draft alone.
//! It also keeps each session's latest feedback with the excerpt it was
//! about, and the one takeaway the writer pinned.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::error::{CmdResult, CommandError};
use crate::files::write_atomic;

pub const MAX_SESSIONS: usize = 30;
pub const MAX_BYTES: usize = 64 * 1024;
/// Drafts go in this folder of the library, one subfolder per plan.
const FOLDER: &str = "Practice";

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Session {
    pub title: String,
    pub exercise: String,
    /// The skill and review criterion; the reflection stands in without it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub focus: Option<String>,
    pub reflection: String,
    /// An earlier session number, starting at 1.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revisit: Option<usize>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Plan {
    pub title: String,
    pub sessions: Vec<Session>,
}

impl Plan {
    /// The same rules the frontend checks before its preview, so a plan that
    /// reaches the store is one the writer could have previewed.
    pub fn validate(&self) -> CmdResult<()> {
        let bad = |m: String| Err(CommandError::Invalid(m));
        if self.title.trim().is_empty() || self.title.contains('\n') {
            return bad("The plan needs a one-line title.".into());
        }
        let n = self.sessions.len();
        if !(1..=MAX_SESSIONS).contains(&n) {
            return bad(format!(
                "A plan has 1 to {MAX_SESSIONS} sessions; this one has {n}."
            ));
        }
        let mut bytes = self.title.len();
        for (i, s) in self.sessions.iter().enumerate() {
            let number = i + 1;
            if s.title.trim().is_empty() || s.title.contains('\n') {
                return bad(format!("Session {number} needs a one-line title."));
            }
            if s.focus.as_deref().is_some_and(|f| f.trim().is_empty()) {
                return bad(format!(
                    "Session {number}'s focus is empty; leave it out instead."
                ));
            }
            if s.exercise.trim().is_empty() || s.reflection.trim().is_empty() {
                return bad(format!(
                    "Session {number} needs an exercise and a Look back question."
                ));
            }
            if let Some(r) = s.revisit {
                if r < 1 || r >= number {
                    return bad(format!(
                        "Session {number} can only revisit an earlier session."
                    ));
                }
            }
            bytes += s.title.len()
                + s.exercise.len()
                + s.reflection.len()
                + s.focus.as_ref().map_or(0, String::len);
        }
        if bytes > MAX_BYTES {
            return bad("The plan is larger than 64 KB.".into());
        }
        Ok(())
    }
}

/// The most text one review or comparison may send or keep.
pub const MAX_EXCERPT_BYTES: usize = 32 * 1024;

/// A Keep or Try note from one review, checked by the frontend against the
/// text it sent before it is saved here.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReviewNote {
    pub kind: NoteKind,
    /// Words from the reviewed excerpt, exactly.
    pub quote: String,
    pub effect: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub experiment: Option<String>,
    /// Up to 32 characters around the quote in the excerpt, to find it again.
    #[serde(default)]
    pub before: String,
    #[serde(default)]
    pub after: String,
    /// False when the quote occurs more than once in the excerpt: the note
    /// shows in Practice but not on the text.
    pub anchored: bool,
    #[serde(default)]
    pub dismissed: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NoteKind {
    Keep,
    Try,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Scope {
    Selection,
    Draft,
}

/// The revised text compared with the reviewed excerpt, and what changed.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Comparison {
    pub scope: Scope,
    pub excerpt: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub clearer: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lost: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unresolved: Option<String>,
    pub created: String,
}

/// A session's latest feedback and the excerpt it was about.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Review {
    pub scope: Scope,
    pub excerpt: String,
    pub notes: Vec<ReviewNote>,
    /// What the excerpt lacks for the model to answer the question.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub missing: Option<String>,
    pub created: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub comparison: Option<Comparison>,
}

impl Review {
    pub fn validate(&self) -> CmdResult<()> {
        let bad = |m: &str| Err(CommandError::Invalid(m.into()));
        if self.excerpt.trim().is_empty() || self.excerpt.len() > MAX_EXCERPT_BYTES {
            return bad("A review needs the text it was about, at most 32 KB.");
        }
        if self.notes.len() > 2
            || self
                .notes
                .iter()
                .filter(|n| n.kind == NoteKind::Keep)
                .count()
                > 1
            || self
                .notes
                .iter()
                .filter(|n| n.kind == NoteKind::Try)
                .count()
                > 1
        {
            return bad("A review has at most one Keep note and one Try note.");
        }
        for n in &self.notes {
            if n.quote.is_empty() || !self.excerpt.contains(&n.quote) || n.effect.trim().is_empty()
            {
                return bad("Each note quotes the reviewed text and says what it does.");
            }
            if n.kind == NoteKind::Keep && n.experiment.is_some() {
                return bad("Only a Try note suggests an experiment.");
            }
        }
        if self.notes.is_empty() && self.missing.is_none() {
            return bad("A review needs a note or what the text is missing.");
        }
        if let Some(c) = &self.comparison {
            if c.excerpt.trim().is_empty() || c.excerpt.len() > MAX_EXCERPT_BYTES {
                return bad("A comparison needs the revised text, at most 32 KB.");
            }
            if c.clearer.is_none() && c.lost.is_none() && c.unresolved.is_none() {
                return bad("A comparison says what became clearer, was lost or is unresolved.");
            }
        }
        Ok(())
    }
}

/// The one takeaway the writer pinned, shown beside later exercises.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Pinned {
    /// The session it was pinned from.
    pub session: usize,
    pub text: String,
}

/// What `practice.json` holds and what the frontend reads.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Practice {
    pub plan: Plan,
    /// The session the writer last started, starting at 1.
    pub current: usize,
    /// Each started session's draft, by session number.
    #[serde(default)]
    pub drafts: BTreeMap<usize, String>,
    #[serde(default)]
    pub completed: BTreeSet<usize>,
    /// Each session's latest review, kept until the writer clears it.
    #[serde(default)]
    pub reviews: BTreeMap<usize, Review>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pinned: Option<Pinned>,
}

pub struct PracticeStore {
    file: PathBuf,
    active: Mutex<Option<Practice>>,
}

impl PracticeStore {
    pub fn load(data_dir: &Path) -> Self {
        let file = data_dir.join("practice.json");
        let active = fs::read_to_string(&file)
            .ok()
            .and_then(|t| serde_json::from_str::<Practice>(&t).ok())
            .filter(|p| p.plan.validate().is_ok());
        PracticeStore {
            file,
            active: Mutex::new(active),
        }
    }

    pub fn get(&self) -> Option<Practice> {
        self.active.lock().unwrap().clone()
    }

    /// Replaces the active plan, or removes it with `None`. Drafts stay
    /// where they are. A plan that fails validation changes nothing.
    pub fn set_plan(&self, plan: Option<Plan>) -> CmdResult<Option<Practice>> {
        if let Some(p) = &plan {
            p.validate()?;
        }
        let next = plan.map(|plan| Practice {
            plan,
            current: 1,
            drafts: BTreeMap::new(),
            completed: BTreeSet::new(),
            reviews: BTreeMap::new(),
            pinned: None,
        });
        self.update(|slot| {
            *slot = next;
            Ok(())
        })
    }

    /// Changes the active practice and saves it.
    pub fn update<T>(
        &self,
        f: impl FnOnce(&mut Option<Practice>) -> CmdResult<T>,
    ) -> CmdResult<Option<Practice>> {
        let mut slot = self.active.lock().unwrap();
        let mut next = slot.clone();
        f(&mut next)?;
        self.save(&next)?;
        *slot = next;
        Ok(slot.clone())
    }

    /// The draft for session `number`: the one it already has while that
    /// file exists, or a new empty document in `Practice/<plan title>/`
    /// under `library`. Still picks the name. Makes it the current session.
    pub fn start(&self, library: &Path, number: usize) -> CmdResult<(String, Option<Practice>)> {
        let mut path = String::new();
        let next = self.update(|slot| {
            let p = slot
                .as_mut()
                .ok_or_else(|| CommandError::Invalid("There's no active plan.".into()))?;
            let session = number
                .checked_sub(1)
                .and_then(|i| p.plan.sessions.get(i))
                .ok_or_else(|| CommandError::Invalid("That session isn't in the plan.".into()))?;
            path = match p.drafts.get(&number).filter(|d| Path::new(d).exists()) {
                Some(d) => d.clone(),
                None => {
                    let folder = library
                        .join(FOLDER)
                        .join(crate::files::name_from_first_line(&p.plan.title));
                    fs::create_dir_all(&folder)?;
                    let name = format!("{number:02} {}", session.title);
                    crate::files::create_document(&folder, &name)?
                        .to_string_lossy()
                        .into_owned()
                }
            };
            p.drafts.insert(number, path.clone());
            p.current = number;
            Ok(())
        })?;
        Ok((path, next))
    }

    /// A document or folder moved through Still: drafts at or under `from`
    /// follow it. Returns whether any draft moved.
    pub fn moved(&self, from: &str, to: &str) -> std::io::Result<bool> {
        let mut slot = self.active.lock().unwrap();
        let Some(p) = slot.as_mut() else {
            return Ok(false);
        };
        let mut changed = false;
        for path in p.drafts.values_mut() {
            if let Some(next) = crate::library::rebase(path, from, to) {
                *path = next;
                changed = true;
            }
        }
        if changed {
            self.save(&slot)
                .map_err(|e| std::io::Error::other(e.to_string()))?;
        }
        Ok(changed)
    }

    /// Forgets drafts whose files are gone, such as drafts sent to the
    /// Trash alone or with their folder, so Start makes new ones. The
    /// files themselves are never touched. Returns whether any was gone.
    pub fn forget_missing(&self) -> CmdResult<bool> {
        let gone = self
            .get()
            .is_some_and(|p| p.drafts.values().any(|d| !Path::new(d).exists()));
        if gone {
            self.update(|slot| {
                if let Some(p) = slot.as_mut() {
                    p.drafts.retain(|_, d| Path::new(d).exists());
                }
                Ok(())
            })?;
        }
        Ok(gone)
    }

    fn save(&self, practice: &Option<Practice>) -> CmdResult<()> {
        match practice {
            None => match fs::remove_file(&self.file) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
                _ => Ok(()),
            },
            Some(p) => {
                if let Some(dir) = self.file.parent() {
                    fs::create_dir_all(dir)?;
                }
                let text =
                    serde_json::to_vec_pretty(p).map_err(|e| CommandError::Io(e.to_string()))?;
                Ok(write_atomic(&self.file, &text)?)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tempdir(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("writer-practice-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn session(revisit: Option<usize>) -> Session {
        Session {
            title: "A".into(),
            exercise: "Write.".into(),
            focus: None,
            reflection: "Why?".into(),
            revisit,
        }
    }

    #[test]
    fn a_plan_survives_a_restart_and_drafts_follow_a_folder_move() {
        let dir = tempdir("restart");
        let store = PracticeStore::load(&dir);
        let plan = Plan {
            title: "T".into(),
            sessions: vec![session(None), session(Some(1))],
        };
        store.set_plan(Some(plan.clone())).unwrap();
        store
            .update(|p| {
                let p = p.as_mut().unwrap();
                p.drafts.insert(1, "/lib/Practice/T/01 A.md".into());
                p.completed.insert(1);
                Ok(())
            })
            .unwrap();
        assert!(store.moved("/lib/Practice", "/lib/Old practice").unwrap());
        // A folder whose name only starts the same isn't the drafts' folder.
        assert!(!store.moved("/lib/Old", "/lib/New").unwrap());
        let again = PracticeStore::load(&dir).get().unwrap();
        assert_eq!(again.plan, plan);
        assert_eq!(again.drafts[&1], "/lib/Old practice/T/01 A.md");
        assert!(again.completed.contains(&1));
        // Removing the plan forgets the state, not the draft files.
        store.set_plan(None).unwrap();
        assert!(PracticeStore::load(&dir).get().is_none());
    }

    #[test]
    fn reopening_an_unfinished_session_resumes_the_same_file() {
        let dir = tempdir("resume");
        let library = dir.join("lib");
        fs::create_dir_all(&library).unwrap();
        let store = PracticeStore::load(&dir);
        store
            .set_plan(Some(Plan {
                title: "The Crossing Book".into(),
                sessions: vec![session(None), session(Some(1))],
            }))
            .unwrap();
        let (first, _) = store.start(&library, 1).unwrap();
        assert_eq!(
            first,
            library
                .join("Practice/The Crossing Book/01 A.md")
                .to_string_lossy()
        );
        fs::write(&first, "The ferryman held out his palm.").unwrap();
        // After a restart, the same session opens the same file, untouched.
        let store = PracticeStore::load(&dir);
        assert_eq!(store.start(&library, 1).unwrap().0, first);
        assert_eq!(
            fs::read_to_string(&first).unwrap(),
            "The ferryman held out his palm."
        );
        // A second session gets its own file; a draft that is gone gets a new one.
        let (second, _) = store.start(&library, 2).unwrap();
        assert_ne!(second, first);
        fs::remove_file(&second).unwrap();
        assert!(Path::new(&store.start(&library, 2).unwrap().0).exists());
        assert!(store.start(&library, 3).is_err());
        // Trashing the plan's folder forgets both drafts and keeps the plan.
        fs::remove_dir_all(library.join("Practice")).unwrap();
        assert!(store.forget_missing().unwrap());
        let p = store.get().unwrap();
        assert!(p.drafts.is_empty());
        assert_eq!(p.plan.sessions.len(), 2);
        assert!(!store.forget_missing().unwrap());
        // Start makes the folder and a new draft again.
        let (again, _) = store.start(&library, 1).unwrap();
        fs::write(&again, "Kept.").unwrap();
        // Removing the plan leaves the drafts where they are.
        store.set_plan(None).unwrap();
        assert!(Path::new(&again).exists());
    }

    #[test]
    fn an_invalid_plan_leaves_the_active_plan_unchanged() {
        let dir = tempdir("invalid");
        let store = PracticeStore::load(&dir);
        let good = Plan {
            title: "T".into(),
            sessions: vec![session(None)],
        };
        store.set_plan(Some(good.clone())).unwrap();
        let forward = Plan {
            title: "U".into(),
            sessions: vec![session(Some(1))],
        };
        assert!(store.set_plan(Some(forward)).is_err());
        let empty = Plan {
            title: "U".into(),
            sessions: vec![],
        };
        assert!(store.set_plan(Some(empty)).is_err());
        assert_eq!(PracticeStore::load(&dir).get().unwrap().plan, good);
        // Unknown fields are refused when the plan arrives.
        assert!(serde_json::from_str::<Plan>(
            r#"{"title":"T","sessions":[{"title":"A","exercise":"W","reflection":"R","run":"x"}]}"#
        )
        .is_err());
    }

    fn note(kind: NoteKind, quote: &str) -> ReviewNote {
        ReviewNote {
            kind,
            quote: quote.into(),
            effect: "It works.".into(),
            experiment: None,
            before: String::new(),
            after: String::new(),
            anchored: true,
            dismissed: false,
        }
    }

    #[test]
    fn a_review_is_kept_per_session_until_cleared_or_the_plan_goes() {
        let dir = tempdir("review");
        // A practice.json from before reviews loads as it was.
        fs::write(
            dir.join("practice.json"),
            r#"{"plan":{"title":"T","sessions":[{"title":"A","exercise":"W","reflection":"R"}]},"current":1,"drafts":{},"completed":[]}"#,
        )
        .unwrap();
        let store = PracticeStore::load(&dir);
        assert!(store.get().unwrap().reviews.is_empty());
        let review = Review {
            scope: Scope::Selection,
            excerpt: "He swept the coins into his sleeve. He dipped his pen.".into(),
            notes: vec![
                note(NoteKind::Keep, "swept the coins"),
                note(NoteKind::Try, "He dipped his pen."),
            ],
            missing: None,
            created: "t".into(),
            comparison: None,
        };
        review.validate().unwrap();
        store
            .update(|p| {
                let p = p.as_mut().unwrap();
                p.reviews.insert(1, review.clone());
                p.pinned = Some(Pinned {
                    session: 1,
                    text: "Show where the ink lands".into(),
                });
                Ok(())
            })
            .unwrap();
        let again = PracticeStore::load(&dir).get().unwrap();
        assert_eq!(again.reviews[&1], review);
        assert_eq!(again.pinned.unwrap().text, "Show where the ink lands");
        // A new plan starts without the old reviews or pin.
        store
            .set_plan(Some(Plan {
                title: "U".into(),
                sessions: vec![session(None)],
            }))
            .unwrap();
        let fresh = store.get().unwrap();
        assert!(fresh.reviews.is_empty() && fresh.pinned.is_none());

        // What a review may hold: quotes from its excerpt, one note of each kind.
        let bad = |f: &dyn Fn(&mut Review)| {
            let mut r = review.clone();
            f(&mut r);
            r.validate().is_err()
        };
        assert!(bad(&|r| r.notes[0].quote = "not in the text".into()));
        assert!(bad(&|r| r.notes[1].kind = NoteKind::Keep));
        assert!(bad(&|r| r.notes.push(note(NoteKind::Try, "pen"))));
        assert!(bad(&|r| r.notes[0].experiment = Some("Rewrite it.".into())));
        assert!(bad(&|r| r.notes.clear()));
        assert!(serde_json::from_str::<ReviewNote>(
            r#"{"kind":"keep","quote":"q","effect":"e","anchored":true,"score":9}"#
        )
        .is_err());
    }
}
