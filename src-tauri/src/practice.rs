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

/// Words a review quotes, found in the text it was about by the frontend.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Quote {
    pub text: String,
    /// Up to 32 characters around the words, to find them again.
    #[serde(default)]
    pub before: String,
    #[serde(default)]
    pub after: String,
    /// The words occur once, within one paragraph, so a click selects them.
    pub anchored: bool,
}

/// One point of a review or comparison: a headline, the lines it is about,
/// why, and for something to improve, what to try.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Point {
    pub point: String,
    #[serde(default)]
    pub quotes: Vec<Quote>,
    pub why: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub r#try: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LookBack {
    pub quote: Quote,
    pub why: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Scope {
    Selection,
    Draft,
}

/// The revised text compared with the reviewed excerpt, and what changed.
/// Quotes in `lost` are from the reviewed excerpt; the others from `excerpt`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Comparison {
    pub scope: Scope,
    pub excerpt: String,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub clearer: Vec<Point>,
    #[serde(default)]
    pub lost: Vec<Point>,
    #[serde(default)]
    pub unresolved: Vec<Point>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next: Option<String>,
    pub created: String,
}

/// A session's latest feedback and the excerpt it was about.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Review {
    pub scope: Scope,
    pub excerpt: String,
    /// How the excerpt did on the session's focus.
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub works: Vec<Point>,
    #[serde(default)]
    pub improve: Vec<Point>,
    /// The model's answer to the session's question.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub look_back: Option<LookBack>,
    /// One piece of advice for the next session.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next: Option<String>,
    /// What the excerpt lacks for the model to answer the question.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub missing: Option<String>,
    pub created: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub comparison: Option<Comparison>,
}

/// The most points in one list of a review or comparison, and quotes in one point.
const MAX_POINTS: usize = 5;
const MAX_QUOTES: usize = 3;

/// Each point has a headline and a reason and quotes only `source`.
fn points_ok(points: &[Point], source: &str, may_try: bool) -> bool {
    points.len() <= MAX_POINTS
        && points.iter().all(|p| {
            !p.point.trim().is_empty()
                && !p.why.trim().is_empty()
                && (may_try || p.r#try.is_none())
                && p.quotes.len() <= MAX_QUOTES
                && p.quotes.iter().all(|q| quoted(q, source))
        })
}

fn quoted(q: &Quote, source: &str) -> bool {
    !q.text.is_empty() && source.contains(&q.text)
}

impl Review {
    pub fn validate(&self) -> CmdResult<()> {
        let bad = |m: &str| Err(CommandError::Invalid(m.into()));
        if self.excerpt.trim().is_empty() || self.excerpt.len() > MAX_EXCERPT_BYTES {
            return bad("A review needs the text it was about, at most 32 KB.");
        }
        if !points_ok(&self.works, &self.excerpt, false)
            || !points_ok(&self.improve, &self.excerpt, true)
            || self
                .look_back
                .as_ref()
                .is_some_and(|l| !quoted(&l.quote, &self.excerpt) || l.why.trim().is_empty())
        {
            return bad(
                "Each point quotes only the reviewed text and says why, at most five to a list.",
            );
        }
        if self.summary.trim().is_empty()
            && self.works.is_empty()
            && self.improve.is_empty()
            && self.look_back.is_none()
            && self.missing.is_none()
        {
            return bad("A review needs feedback or what the text is missing.");
        }
        if let Some(c) = &self.comparison {
            if c.excerpt.trim().is_empty() || c.excerpt.len() > MAX_EXCERPT_BYTES {
                return bad("A comparison needs the revised text, at most 32 KB.");
            }
            if !points_ok(&c.clearer, &c.excerpt, false)
                || !points_ok(&c.unresolved, &c.excerpt, false)
                || !points_ok(&c.lost, &self.excerpt, false)
            {
                return bad("Each point quotes the version it is about and says why.");
            }
            if c.summary.trim().is_empty()
                && c.clearer.is_empty()
                && c.lost.is_empty()
                && c.unresolved.is_empty()
            {
                return bad("A comparison says what became clearer, was lost or is unresolved.");
            }
        }
        Ok(())
    }
}

/// Reviews as `practice.json` holds them. A review in an earlier format,
/// such as v0.2.7's Keep and Try notes, is left out rather than failing the
/// whole plan.
fn lenient_reviews<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<BTreeMap<usize, Review>, D::Error> {
    let raw = BTreeMap::<usize, serde_json::Value>::deserialize(d)?;
    Ok(raw
        .into_iter()
        .filter_map(|(k, v)| serde_json::from_value(v).ok().map(|r| (k, r)))
        .collect())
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
    #[serde(default, deserialize_with = "lenient_reviews")]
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

    fn point(quote: &str) -> Point {
        Point {
            point: "It works.".into(),
            quotes: vec![Quote {
                text: quote.into(),
                before: String::new(),
                after: String::new(),
                anchored: true,
            }],
            why: "Because.".into(),
            r#try: None,
        }
    }

    #[test]
    fn a_review_is_kept_per_session_until_cleared_or_the_plan_goes() {
        let dir = tempdir("review");
        // A practice.json from before reviews loads as it was, and one from
        // v0.2.7 loads without its Keep and Try review.
        fs::write(
            dir.join("practice.json"),
            r#"{"plan":{"title":"T","sessions":[{"title":"A","exercise":"W","reflection":"R"}]},"current":1,"drafts":{},"completed":[]}"#,
        )
        .unwrap();
        assert!(PracticeStore::load(&dir).get().unwrap().reviews.is_empty());
        fs::write(
            dir.join("practice.json"),
            r#"{"plan":{"title":"T","sessions":[{"title":"A","exercise":"W","reflection":"R"}]},"current":1,"drafts":{"1":"/d.md"},"completed":[1],"reviews":{"1":{"scope":"draft","excerpt":"He dipped his pen.","notes":[{"kind":"keep","quote":"his pen","effect":"e","anchored":true}],"created":"t"}}}"#,
        )
        .unwrap();
        let store = PracticeStore::load(&dir);
        let old = store.get().unwrap();
        assert!(old.reviews.is_empty() && old.completed.contains(&1) && old.drafts.len() == 1);
        let review = Review {
            scope: Scope::Selection,
            excerpt: "He swept the coins into his sleeve. He dipped his pen.".into(),
            summary: "A decision made visible.".into(),
            works: vec![point("swept the coins")],
            improve: vec![Point {
                r#try: Some("Show where the ink lands.".into()),
                ..point("He dipped his pen.")
            }],
            look_back: Some(LookBack {
                quote: point("his sleeve").quotes.remove(0),
                why: "It hides the money.".into(),
            }),
            next: Some("Trust gestures.".into()),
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

        // What a review may hold: quotes from its excerpt, a reason for each
        // point, an experiment only for something to improve, five points a list.
        let bad = |f: &dyn Fn(&mut Review)| {
            let mut r = review.clone();
            f(&mut r);
            r.validate().is_err()
        };
        assert!(bad(
            &|r| r.works[0].quotes[0].text = "not in the text".into()
        ));
        assert!(bad(
            &|r| r.look_back.as_mut().unwrap().quote.text = "Ral".into()
        ));
        assert!(bad(&|r| r.works[0].why = " ".into()));
        assert!(bad(&|r| r.works[0].r#try = Some("Rewrite it.".into())));
        assert!(bad(&|r| r.improve = vec![point("pen"); 6]));
        assert!(bad(&|r| {
            r.summary.clear();
            r.works.clear();
            r.improve.clear();
            r.look_back = None;
        }));
        assert!(!bad(&|r| r.works[0].quotes.clear()));
        // Lost points quote the reviewed text; the others the revision.
        let compared = |lost: &str, clearer: &str| {
            let mut r = review.clone();
            r.comparison = Some(Comparison {
                scope: Scope::Draft,
                excerpt: "He signed in red.".into(),
                summary: String::new(),
                clearer: vec![point(clearer)],
                lost: vec![point(lost)],
                unresolved: vec![],
                next: None,
                created: "t".into(),
            });
            r.validate().is_ok()
        };
        assert!(compared("dipped his pen", "in red"));
        assert!(!compared("in red", "in red"));
        assert!(!compared("dipped his pen", "dipped his pen"));
        assert!(serde_json::from_str::<Point>(r#"{"point":"p","why":"w","score":9}"#).is_err());
    }
}
