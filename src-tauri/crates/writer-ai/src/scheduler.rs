//! The review scheduler (section 8): many cheap submissions in, few model
//! calls out. In order: supersede older text, dedupe against past reviews,
//! prefilter, budget, queue, back off, and pause while offline. Work that is
//! cancelled never produces feedback; the activity log notes it.

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::sync::Notify;

use crate::anchors::{on_block, repeats};
use crate::prefilter;
use crate::providers::{resolve, supports_tools, CancelToken, ModelError, ReviewTurn};
use crate::reviewers::{self, Reviewer, Scope, SubmitReview};
use crate::sentences::{sentences, Sentence};
use crate::util::{day, fnv1a64, iso, normalize, now_ms, words, write_atomic};
use crate::{
    ActivityStep, AiEvent, Ctx, Feedback, FeedbackStatus, PauseReason, ProviderSetting,
    ReviewContext, ReviewRequest, Trigger,
};

const HOUR_MS: u64 = 3600 * 1000;
const CACHE_SIZE: usize = 5000;
const BACKOFF_START_MS: u64 = 30 * 1000;
const BACKOFF_MAX_MS: u64 = 10 * 60 * 1000;
/// Cards on one block, all reviewers together.
const CARDS_PER_BLOCK: usize = 3;
/// Queued jobs kept per document; older ones drop first.
const QUEUE_PER_DOC: usize = 20;
const TURN_SECONDS: u64 = 180;

/// What a turn reviews: the block and the sentences comments may name.
#[derive(Clone)]
struct Job {
    id: u64,
    doc: String,
    block_id: String,
    text: String,
    markdown: String,
    context: ReviewContext,
    reviewer: Arc<Reviewer>,
    under_review: Vec<Sentence>,
    /// Dedupe keys recorded once the turn succeeds.
    keys: Vec<String>,
    on_demand: bool,
    provider: ProviderSetting,
    model: String,
    /// For `sources`: the card it adds sources to.
    card: Option<Feedback>,
    cancel: CancelToken,
}

struct Running {
    id: u64,
    doc: String,
    reviewer: String,
    norm: String,
    cancel: CancelToken,
}

struct Backoff {
    until: u64,
    delay: u64,
}

#[derive(Default)]
struct State {
    queue: Vec<Job>,
    running: Vec<Running>,
    hourly: VecDeque<u64>,
    daily: (String, u64),
    backoff: HashMap<String, Backoff>,
    offline: bool,
    /// Dedupe key -> last used.
    cache: BTreeMap<String, u64>,
    next_id: u64,
}

struct Shared {
    ctx: Arc<Ctx>,
    state: Mutex<State>,
    wake: Notify,
    stop: AtomicBool,
}

pub struct Scheduler {
    shared: Arc<Shared>,
}

fn plural(n: usize, what: &str) -> String {
    format!("{n} {what}{}", if n == 1 { "" } else { "s" })
}

fn cache_key(reviewer: &str, text: &str) -> String {
    format!("{reviewer}:{:016x}", fnv1a64(normalize(text).as_bytes()))
}

/// Whether a new submission is a later version of a block that was
/// submitted before: one text continues the other, or most words are shared.
fn same_block(old: &str, new: &str) -> bool {
    if old.is_empty() || new.is_empty() {
        return false;
    }
    if old.starts_with(new) || new.starts_with(old) {
        return true;
    }
    let a: HashSet<String> = words(old).into_iter().collect();
    let b: HashSet<String> = words(new).into_iter().collect();
    let union = a.union(&b).count();
    union > 0 && a.intersection(&b).count() as f64 / union as f64 >= 0.5
}

impl Shared {
    fn cache_file(&self) -> PathBuf {
        self.ctx.dirs.data.join("cache/reviews.json")
    }

    fn budget_file(&self) -> PathBuf {
        self.ctx.dirs.data.join("cache/budget.json")
    }

    fn load(&self) {
        let mut state = self.state.lock().unwrap();
        if let Ok(text) = std::fs::read_to_string(self.cache_file()) {
            state.cache = serde_json::from_str(&text).unwrap_or_default();
        }
        if let Ok(text) = std::fs::read_to_string(self.budget_file()) {
            state.daily = serde_json::from_str(&text).unwrap_or_default();
        }
    }

    fn save_cache(&self, state: &State) {
        let _ = write_atomic(
            &self.cache_file(),
            &serde_json::to_vec(&state.cache).unwrap_or_default(),
        );
    }

    fn save_budget(&self, state: &State) {
        let _ = write_atomic(
            &self.budget_file(),
            &serde_json::to_vec(&state.daily).unwrap_or_default(),
        );
    }

    /// Rolls the hourly and daily windows over, and drops expired backoffs.
    fn roll(&self, state: &mut State, now: u64) {
        while state
            .hourly
            .front()
            .is_some_and(|t| now.saturating_sub(*t) >= HOUR_MS)
        {
            state.hourly.pop_front();
        }
        let today = day(now);
        if state.daily.0 != today {
            state.daily = (today, 0);
        }
    }

    fn paused(&self, state: &State) -> Option<PauseReason> {
        let s = self.ctx.settings().ambient;
        if state.daily.1 >= s.daily_token_budget {
            Some(PauseReason::DailyBudget)
        } else if state.offline {
            Some(PauseReason::Offline)
        } else if state.hourly.len() >= s.max_runs_per_hour as usize {
            Some(PauseReason::HourlyLimit)
        } else if !state.queue.is_empty()
            && state.queue.iter().all(|j| {
                state
                    .backoff
                    .get(&j.provider.id)
                    .is_some_and(|b| b.until > now_ms())
            })
        {
            Some(PauseReason::ProviderBackoff)
        } else {
            None
        }
    }

    fn status(&self, state: &State) -> AiEvent {
        let s = self.ctx.settings().ambient;
        AiEvent::Status {
            running: state.running.len(),
            queued: state.queue.len(),
            paused: self.paused(state),
            runs_this_hour: state.hourly.len(),
            max_runs_per_hour: s.max_runs_per_hour,
            tokens_today: state.daily.1,
            daily_token_budget: s.daily_token_budget,
        }
    }

    fn activity(&self, job: &Job, step: ActivityStep, detail: impl Into<String>) {
        self.ctx.emit(AiEvent::Activity {
            doc: job.doc.clone(),
            block_id: job.block_id.clone(),
            reviewer: job.reviewer.id.clone(),
            step,
            detail: detail.into(),
        });
    }

    fn emit_status(&self) {
        let event = {
            let state = self.state.lock().unwrap();
            self.status(&state)
        };
        self.ctx.emit(event);
    }

    /// Takes the next job that may run now, or says how long to wait.
    fn pick(&self) -> Result<Job, Option<Duration>> {
        let s = self.ctx.settings();
        let now = now_ms();
        let mut state = self.state.lock().unwrap();
        self.roll(&mut state, now);
        if state.running.len() >= s.ambient.max_concurrent.max(1) as usize || state.queue.is_empty()
        {
            return Err(None);
        }
        if state.daily.1 >= s.ambient.daily_token_budget {
            return Err(None);
        }
        let hourly_full = state.hourly.len() >= s.ambient.max_runs_per_hour as usize;
        let mut order: Vec<usize> = (0..state.queue.len()).collect();
        order.sort_by_key(|&i| std::cmp::Reverse(state.queue[i].id));
        let chosen = order.into_iter().find(|&i| {
            let job = &state.queue[i];
            let backing_off = state
                .backoff
                .get(&job.provider.id)
                .is_some_and(|b| b.until > now);
            !backing_off && (job.on_demand || (!hourly_full && !state.offline))
        });
        let Some(i) = chosen else {
            let mut wait = state
                .backoff
                .values()
                .map(|b| b.until.saturating_sub(now))
                .filter(|w| *w > 0)
                .min();
            if hourly_full {
                if let Some(oldest) = state.hourly.front() {
                    let roll = (oldest + HOUR_MS).saturating_sub(now);
                    wait = Some(wait.map_or(roll, |w| w.min(roll)));
                }
            }
            return Err(wait.map(|w| Duration::from_millis(w.max(50))));
        };
        let job = state.queue.remove(i);
        state.hourly.push_back(now);
        state.running.push(Running {
            id: job.id,
            doc: job.doc.clone(),
            reviewer: job.reviewer.id.clone(),
            norm: normalize(&job.text),
            cancel: job.cancel.clone(),
        });
        Ok(job)
    }

    fn enqueue(&self, state: &mut State, mut job: Job) {
        state.next_id += 1;
        job.id = state.next_id;
        state.queue.push(job);
        let doc = state
            .queue
            .last()
            .map(|j| j.doc.clone())
            .unwrap_or_default();
        let mut of_doc: Vec<u64> = state
            .queue
            .iter()
            .filter(|j| j.doc == doc)
            .map(|j| j.id)
            .collect();
        if of_doc.len() > QUEUE_PER_DOC {
            of_doc.sort_unstable();
            let drop: HashSet<u64> = of_doc[..of_doc.len() - QUEUE_PER_DOC]
                .iter()
                .copied()
                .collect();
            state.queue.retain(|j| !drop.contains(&j.id));
        }
    }

    fn settle(&self, doc: &str, block_id: &str) {
        self.ctx.emit(AiEvent::Feedback {
            doc: doc.to_string(),
            block_id: block_id.to_string(),
            items: vec![],
        });
    }

    fn submit(&self, req: ReviewRequest) {
        let s = self.ctx.settings();
        if !s.enabled {
            return;
        }
        let on_demand = req.trigger == Trigger::OnDemand;
        if !on_demand && !s.ambient.enabled {
            self.settle(&req.doc, &req.block_id);
            return;
        }
        let model_ref = if on_demand {
            &s.on_demand_model
        } else {
            &s.ambient_model
        };
        let provider = match resolve(&s, model_ref) {
            Ok(p) => p,
            Err(e) => {
                // An empty reviewer: no reviewer ran, the block failed as a whole.
                self.ctx.emit(AiEvent::Activity {
                    doc: req.doc.clone(),
                    block_id: req.block_id.clone(),
                    reviewer: String::new(),
                    step: ActivityStep::Failed,
                    detail: e.to_string(),
                });
                self.ctx.emit(AiEvent::ProviderError {
                    provider: model_ref.provider.clone(),
                    message: e.to_string(),
                });
                self.settle(&req.doc, &req.block_id);
                return;
            }
        };
        let all = sentences(&req.block_id, &req.text);
        let norm = normalize(&req.text);
        let mut queued = false;
        // Activity for the developer log, emitted once the lock is released.
        let mut log: Vec<AiEvent> = Vec::new();
        let mut note = |reviewer: &str, step: ActivityStep, detail: String| {
            log.push(AiEvent::Activity {
                doc: req.doc.clone(),
                block_id: req.block_id.clone(),
                reviewer: reviewer.to_string(),
                step,
                detail,
            })
        };
        {
            let mut state = self.state.lock().unwrap();
            // Supersede: newer text of the same block replaces older work.
            let old: Vec<u64> = state
                .queue
                .iter()
                .filter(|j| {
                    j.doc == req.doc && j.card.is_none() && same_block(&normalize(&j.text), &norm)
                })
                .map(|j| j.id)
                .collect();
            for j in state.queue.iter().filter(|j| old.contains(&j.id)) {
                j.cancel.cancel();
                note(
                    &j.reviewer.id,
                    ActivityStep::Cancelled,
                    "newer text replaced it".into(),
                );
            }
            state.queue.retain(|j| !old.contains(&j.id));
            for r in state
                .running
                .iter()
                .filter(|r| r.doc == req.doc && same_block(&r.norm, &norm))
            {
                r.cancel.cancel();
                note(
                    &r.reviewer,
                    ActivityStep::Cancelled,
                    "newer text replaced it".into(),
                );
            }
            // A new submission is the probe that ends an offline pause.
            state.offline = false;
            for reviewer in reviewers::all() {
                if !s.reviewer_on(&reviewer.id) {
                    continue;
                }
                let needs_tools = !reviewer.tools.is_empty();
                if needs_tools && !supports_tools(&provider, &model_ref.model) {
                    note(
                        &reviewer.id,
                        ActivityStep::Skipped,
                        "the model can't use tools".into(),
                    );
                    continue;
                }
                let (under_review, keys): (Vec<Sentence>, Vec<String>) = match &reviewer.scope {
                    Scope::Follows(_) => continue,
                    Scope::Paragraph if req.trigger == Trigger::Sentence => {
                        note(
                            &reviewer.id,
                            ActivityStep::Skipped,
                            "waits for the paragraph's end".into(),
                        );
                        continue;
                    }
                    Scope::Sentence => {
                        let (mut seen, mut unmatched) = (0, 0);
                        let picked: (Vec<Sentence>, Vec<String>) = all
                            .iter()
                            .filter_map(|sentence| {
                                let key = cache_key(&reviewer.id, &sentence.text);
                                let fresh = on_demand || !state.cache.contains_key(&key);
                                let wanted = on_demand
                                    || prefilter::matches(
                                        &reviewer.triggers,
                                        reviewer.min_words,
                                        &sentence.text,
                                        &sentence.text,
                                    );
                                seen += usize::from(!fresh);
                                unmatched += usize::from(fresh && !wanted);
                                (fresh && wanted).then(|| (sentence.clone(), key))
                            })
                            .unzip();
                        if picked.0.is_empty() {
                            let mut why = Vec::new();
                            if unmatched > 0 {
                                why.push(format!(
                                    "no trigger matched in {}",
                                    plural(unmatched, "sentence")
                                ));
                            }
                            if seen > 0 {
                                why.push(format!("{} already reviewed", plural(seen, "sentence")));
                            }
                            note(&reviewer.id, ActivityStep::Skipped, why.join(", "));
                        }
                        picked
                    }
                    Scope::Paragraph => {
                        let key = cache_key(&reviewer.id, &req.text);
                        let fresh = on_demand || !state.cache.contains_key(&key);
                        let wanted = on_demand
                            || prefilter::matches(
                                &reviewer.triggers,
                                reviewer.min_words,
                                &req.text,
                                &req.markdown,
                            );
                        if fresh && wanted {
                            (all.clone(), vec![key])
                        } else {
                            let why = if !fresh {
                                "already reviewed".to_string()
                            } else if req.text.split_whitespace().count() < reviewer.min_words {
                                format!("under {} words", reviewer.min_words)
                            } else {
                                "no trigger matched".to_string()
                            };
                            note(&reviewer.id, ActivityStep::Skipped, why);
                            (vec![], vec![])
                        }
                    }
                };
                if under_review.is_empty() {
                    continue;
                }
                queued = true;
                let detail = if on_demand {
                    "asked for by the writer".to_string()
                } else {
                    let matched: Vec<&str> = under_review
                        .iter()
                        .flat_map(|sentence| {
                            let text = if reviewer.scope == Scope::Sentence {
                                &sentence.text
                            } else {
                                &req.text
                            };
                            let markdown = if reviewer.scope == Scope::Sentence {
                                &sentence.text
                            } else {
                                &req.markdown
                            };
                            prefilter::matching(&reviewer.triggers, text, markdown)
                        })
                        .fold(Vec::new(), |mut acc, t| {
                            if !acc.contains(&t) {
                                acc.push(t);
                            }
                            acc
                        });
                    format!(
                        "{} · matched: {}",
                        plural(under_review.len(), "sentence"),
                        if matched.is_empty() {
                            "no triggers needed".to_string()
                        } else {
                            matched.join(", ")
                        }
                    )
                };
                note(&reviewer.id, ActivityStep::Queued, detail);
                self.enqueue(
                    &mut state,
                    Job {
                        id: 0,
                        doc: req.doc.clone(),
                        block_id: req.block_id.clone(),
                        text: req.text.clone(),
                        markdown: req.markdown.clone(),
                        context: req.context.clone(),
                        reviewer: reviewer.clone(),
                        under_review,
                        keys,
                        on_demand,
                        provider: provider.clone(),
                        model: model_ref.model.clone(),
                        card: None,
                        cancel: CancelToken::new(),
                    },
                );
            }
        }
        for event in log {
            self.ctx.emit(event);
        }
        if !queued {
            self.settle(&req.doc, &req.block_id);
        }
        self.wake.notify_one();
        self.emit_status();
    }

    /// Builds a job's turn. For `citations`, Still first fetches the cited
    /// pages and checks quotations itself; sources it can't reach become
    /// cards without a model call.
    async fn turn(&self, job: &Job) -> Prepared {
        let s = self.ctx.settings();
        let memory = if s.memory.enabled {
            self.ctx.memory.select(&job.doc, &job.text)
        } else {
            String::new()
        };
        let thresholds = self.ctx.prefs.thresholds(&reviewers::base_confidences());
        let note = crate::preferences::prompt_note(&thresholds, &job.reviewer.id);
        let system = reviewers::system(&job.reviewer, &memory, &note);
        let all = sentences(&job.block_id, &job.text);
        let web = crate::web::TurnWeb::new(self.ctx.clone(), crate::web::Budget::per_turn());
        let mut tools = web.tools(&job.reviewer.tools);
        let mut extra = String::new();
        let mut unreachable = Vec::new();
        let mut review = None;
        let mut sourcing = None;
        if let Some(card) = &job.card {
            extra = format!(
                "The claim flagged as needing evidence: \"{}\"\nWhy it was flagged: {}\nThis turn ends with submit_sources, not submit_review.",
                card.quote, card.comment
            );
            let tool = crate::web::SubmitSources::new(web.clone());
            tools.push(tool.clone());
            sourcing = Some(tool);
        } else {
            if job.reviewer.id == "citations" {
                let report =
                    crate::web::citation_report(&web, &job.markdown, &job.under_review).await;
                extra = report.text;
                unreachable = report.unreachable;
            }
            let tool = SubmitReview::new(
                &job.text,
                &job.under_review,
                (!job.reviewer.tools.is_empty()).then(|| web.book.clone()),
            );
            tools.push(tool.clone());
            review = Some(tool);
        }
        let prompt = reviewers::user_message(&job.context, &all, &job.under_review, &extra);
        Prepared {
            turn: ReviewTurn {
                provider: job.provider.clone(),
                model: job.model.clone(),
                instructions: system,
                prompt,
                tools,
                timeout_secs: TURN_SECONDS,
            },
            review,
            sourcing,
            unreachable,
        }
    }

    /// The comments that reach the margin: confident enough after learned
    /// preferences, not repeating a card on the block, and within the caps.
    fn cards(&self, job: &Job, accepted: Vec<reviewers::Accepted>) -> Vec<Feedback> {
        let thresholds = self.ctx.prefs.thresholds(&reviewers::base_confidences());
        let existing = self.ctx.feedback.all(&job.doc);
        let on = on_block(&existing, &job.text);
        let owned: Vec<Feedback> = on.iter().map(|f| (*f).clone()).collect();
        let open = on
            .iter()
            .filter(|f| f.status == FeedbackStatus::Open)
            .count();
        let mut keep: Vec<reviewers::Accepted> = accepted
            .into_iter()
            .filter(|a| {
                let min = self.ctx.prefs.min_confidence(
                    &thresholds,
                    &job.reviewer.id,
                    &a.kind,
                    job.reviewer.min_confidence,
                );
                a.confidence >= min
                    && !repeats(&owned, &job.reviewer.id, &a.anchored.quote, &a.comment)
            })
            .collect();
        keep.sort_by(|a, b| b.confidence.total_cmp(&a.confidence));
        keep.truncate(
            job.reviewer
                .max_comments
                .min(CARDS_PER_BLOCK.saturating_sub(open)),
        );
        let created = iso(now_ms());
        keep.into_iter()
            .map(|a| Feedback {
                id: crate::util::new_id("f"),
                reviewer: job.reviewer.id.clone(),
                kind: a.kind,
                quote: a.anchored.quote,
                before: a.anchored.before,
                after: a.anchored.after,
                comment: a.comment,
                sources: a.sources,
                confidence: a.confidence,
                status: FeedbackStatus::Open,
                created: created.clone(),
            })
            .collect()
    }

    fn fail(&self, job: &Job, error: ModelError) {
        let now = now_ms();
        {
            let mut state = self.state.lock().unwrap();
            match &error {
                ModelError::Offline(_) => state.offline = true,
                ModelError::RateLimited(retry) => {
                    let delay = state
                        .backoff
                        .get(&job.provider.id)
                        .map_or(BACKOFF_START_MS, |b| (b.delay * 2).min(BACKOFF_MAX_MS));
                    state.backoff.insert(
                        job.provider.id.clone(),
                        Backoff {
                            until: now + retry.unwrap_or(delay),
                            delay,
                        },
                    );
                }
                ModelError::Provider(_) | ModelError::NotConfigured(_) => {
                    let delay = state
                        .backoff
                        .get(&job.provider.id)
                        .map_or(BACKOFF_START_MS, |b| (b.delay * 2).min(BACKOFF_MAX_MS));
                    state.backoff.insert(
                        job.provider.id.clone(),
                        Backoff {
                            until: now + delay,
                            delay,
                        },
                    );
                }
                ModelError::Cancelled => {}
            }
        }
        self.activity(job, ActivityStep::Failed, error.to_string());
        // Offline pauses quietly; the status shows it.
        if !matches!(error, ModelError::Offline(_)) {
            let name = if job.provider.label.is_empty() {
                job.provider.id.clone()
            } else {
                job.provider.label.clone()
            };
            self.ctx.emit(AiEvent::ProviderError {
                provider: name,
                message: error.to_string(),
            });
        }
        if job.card.is_none() {
            self.settle(&job.doc, &job.block_id);
        }
    }

    async fn run(self: Arc<Self>, job: Job) {
        let started = now_ms();
        let model = if job.model.is_empty() {
            "default model"
        } else {
            job.model.as_str()
        };
        self.activity(&job, ActivityStep::Running, model);
        let prepared = self.turn(&job).await;
        let result = if job.cancel.is_cancelled() {
            Err(ModelError::Cancelled)
        } else {
            self.ctx
                .model
                .review(prepared.turn, job.cancel.clone())
                .await
        };
        {
            let mut state = self.state.lock().unwrap();
            state.running.retain(|r| r.id != job.id);
        }
        self.wake.notify_one();
        if job.cancel.is_cancelled() || result == Err(ModelError::Cancelled) {
            self.emit_status();
            return;
        }
        match result {
            Err(e) => self.fail(&job, e),
            Ok(out) => {
                {
                    let mut state = self.state.lock().unwrap();
                    state.backoff.remove(&job.provider.id);
                    self.roll(&mut state, now_ms());
                    state.daily.1 += out.tokens;
                    let now = now_ms();
                    for key in &job.keys {
                        state.cache.insert(key.clone(), now);
                    }
                    if state.cache.len() > CACHE_SIZE {
                        let mut by_age: Vec<(u64, String)> =
                            state.cache.iter().map(|(k, t)| (*t, k.clone())).collect();
                        by_age.sort();
                        for (_, k) in by_age.into_iter().take(state.cache.len() - CACHE_SIZE) {
                            state.cache.remove(&k);
                        }
                    }
                    self.save_cache(&state);
                    self.save_budget(&state);
                }
                let result = self.finish(
                    &job,
                    prepared.review,
                    prepared.sourcing,
                    prepared.unreachable,
                );
                let secs = now_ms().saturating_sub(started) as f64 / 1000.0;
                self.activity(
                    &job,
                    ActivityStep::Done,
                    format!("{result} · {secs:.1} s · {} tokens", out.tokens),
                );
            }
        }
        self.emit_status();
    }

    /// Saves and sends a turn's cards, and says in a few words what came of it.
    fn finish(
        &self,
        job: &Job,
        review: Option<Arc<SubmitReview>>,
        sourcing: Option<Arc<crate::web::SubmitSources>>,
        unreachable: Vec<crate::web::Unreachable>,
    ) -> String {
        if let (Some(mut card), Some(tool)) = (job.card.clone(), sourcing) {
            card.sources = tool.sources();
            if !card.sources.is_empty()
                && self.ctx.feedback.update(&job.doc, &card).unwrap_or(false)
            {
                let added = plural(card.sources.len(), "source");
                self.ctx.emit(AiEvent::Feedback {
                    doc: job.doc.clone(),
                    block_id: job.block_id.clone(),
                    items: vec![card],
                });
                return format!("{added} added");
            }
            return "no sources found".into();
        }
        let mut accepted = review.map(|r| r.accepted()).unwrap_or_default();
        for u in unreachable {
            if let Ok(anchored) =
                crate::anchors::anchor(&job.text, &job.under_review, &u.sentence, &u.quote)
            {
                accepted.push(reviewers::Accepted {
                    anchored,
                    kind: "unreachable".into(),
                    comment: format!("Couldn't open the cited source ({}): {}.", u.url, u.reason),
                    confidence: 1.0,
                    sources: vec![],
                });
            }
        }
        let proposed = accepted.len();
        let cards = self.cards(job, accepted);
        let result = match (proposed, cards.len()) {
            (0, _) => "nothing to say".to_string(),
            (p, 0) => format!(
                "{}, none kept (low confidence, a repeat, or the block is full)",
                plural(p, "comment")
            ),
            (_, n) => plural(n, "card"),
        };
        if let Err(e) = self.ctx.feedback.add(&job.doc, &cards) {
            eprintln!("Still: couldn't save feedback: {e}");
        }
        let s = self.ctx.settings();
        if job.reviewer.id == "claims"
            && s.research.enabled
            && s.reviewer_on("sources")
            && supports_tools(&job.provider, &job.model)
        {
            if let Some(sources) = reviewers::get("sources") {
                let mut state = self.state.lock().unwrap();
                for card in &cards {
                    self.enqueue(
                        &mut state,
                        Job {
                            reviewer: sources.clone(),
                            card: Some(card.clone()),
                            keys: vec![],
                            cancel: CancelToken::new(),
                            ..job.clone()
                        },
                    );
                }
            }
            self.wake.notify_one();
        }
        self.ctx.emit(AiEvent::Feedback {
            doc: job.doc.clone(),
            block_id: job.block_id.clone(),
            items: cards,
        });
        result
    }
}

struct Prepared {
    turn: ReviewTurn,
    review: Option<Arc<SubmitReview>>,
    sourcing: Option<Arc<crate::web::SubmitSources>>,
    unreachable: Vec<crate::web::Unreachable>,
}

impl Scheduler {
    pub fn start(ctx: Arc<Ctx>) -> Scheduler {
        let shared = Arc::new(Shared {
            ctx: ctx.clone(),
            state: Mutex::new(State::default()),
            wake: Notify::new(),
            stop: AtomicBool::new(false),
        });
        shared.load();
        let looping = shared.clone();
        ctx.rt.spawn(async move {
            while !looping.stop.load(Ordering::SeqCst) {
                match looping.pick() {
                    Ok(job) => {
                        looping.emit_status();
                        looping.ctx.rt.spawn(looping.clone().run(job));
                    }
                    Err(wait) => {
                        let wait = wait.unwrap_or(Duration::from_secs(60));
                        tokio::select! {
                            _ = looping.wake.notified() => {}
                            _ = tokio::time::sleep(wait) => { looping.emit_status(); }
                        }
                    }
                }
            }
        });
        Scheduler { shared }
    }

    pub fn submit(&self, req: ReviewRequest) {
        self.shared.submit(req);
    }

    pub fn cancel_document(&self, doc: &str) {
        {
            let mut state = self.shared.state.lock().unwrap();
            for j in state.queue.iter().filter(|j| j.doc == doc) {
                j.cancel.cancel();
            }
            state.queue.retain(|j| j.doc != doc);
            for r in state.running.iter().filter(|r| r.doc == doc) {
                r.cancel.cancel();
            }
        }
        self.shared.emit_status();
    }

    pub fn settings_changed(&self) {
        if !self.shared.ctx.settings().enabled {
            self.cancel_all();
        }
        self.shared.wake.notify_one();
        self.shared.emit_status();
    }

    fn cancel_all(&self) {
        let mut state = self.shared.state.lock().unwrap();
        for j in &state.queue {
            j.cancel.cancel();
        }
        state.queue.clear();
        for r in &state.running {
            r.cancel.cancel();
        }
    }

    pub fn shutdown(&self) {
        self.shared.stop.store(true, Ordering::SeqCst);
        self.cancel_all();
        self.shared.wake.notify_one();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::script::{call, done, Scripted};
    use crate::tests::{test_ai_with, test_settings, wait_for, Events};
    use crate::ReviewOutput;
    use serde_json::json;

    const CLAIM: &str = "Remote workers are three times more likely to burn out.";

    /// Only `claims`, so each submission is at most one turn.
    fn claims_only() -> crate::AiSettings {
        let mut s = test_settings();
        for (id, on) in s.reviewers.iter_mut() {
            *on = id == "claims";
        }
        s
    }

    fn request(block: &str, text: &str, trigger: Trigger) -> ReviewRequest {
        ReviewRequest {
            doc: "/essay.md".into(),
            block_id: block.into(),
            markdown: text.into(),
            text: text.into(),
            trigger,
            context: ReviewContext::default(),
        }
    }

    fn feedback_for(block: &'static str) -> impl Fn(&AiEvent) -> Option<Vec<Feedback>> {
        move |e| match e {
            AiEvent::Feedback {
                block_id, items, ..
            } if block_id == block => Some(items.clone()),
            _ => None,
        }
    }

    fn paused(reason: PauseReason) -> impl Fn(&AiEvent) -> Option<()> {
        move |e| matches!(e, AiEvent::Status { paused: Some(r), .. } if *r == reason).then_some(())
    }

    fn count(events: &Events, pick: impl Fn(&AiEvent) -> bool) -> usize {
        events.lock().unwrap().iter().filter(|e| pick(e)).count()
    }

    /// Flags the claim in sentence 1 of whatever block it is given.
    fn flags_claims() -> Arc<Scripted> {
        Scripted::new(|turn| {
            Box::pin(async move {
                let label = turn
                    .prompt
                    .split("[#")
                    .nth(1)
                    .and_then(|r| r.split(']').next())
                    .unwrap()
                    .to_string();
                call(&turn, "submit_review", json!({ "comments": [
                    { "sentence": label, "quote": "three times more likely", "kind": "statistic", "comment": "Which study?", "confidence": 0.9 },
                    { "sentence": label, "quote": "burn out", "kind": "statistic", "comment": "Unsure.", "confidence": 0.2 }
                ]}))
                .await
                .unwrap();
                done()
            })
        })
    }

    /// The activity log's steps for one block, in order.
    fn steps(events: &Events, block: &str) -> Vec<(ActivityStep, String)> {
        events
            .lock()
            .unwrap()
            .iter()
            .filter_map(|e| match e {
                AiEvent::Activity {
                    block_id,
                    step,
                    detail,
                    ..
                } if block_id == block => Some((*step, detail.clone())),
                _ => None,
            })
            .collect()
    }

    async fn settle() {
        tokio::time::sleep(Duration::from_millis(200)).await;
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_review_becomes_cards_and_text_already_reviewed_is_not_sent_again() {
        let model = flags_claims();
        let (ai, events) = test_ai_with(model.clone(), claims_only());
        ai.submit(request("b1", CLAIM, Trigger::Sentence));
        let cards = wait_for(&events, feedback_for("b1")).await;
        assert_eq!(cards.len(), 1, "the unconfident comment is dropped");
        assert_eq!(
            (cards[0].reviewer.as_str(), cards[0].quote.as_str()),
            ("claims", "three times more likely")
        );
        assert_eq!(cards[0].before, "Remote workers are ");
        assert_eq!(ai.feedback("/essay.md"), cards);
        // The same sentence again, in another block, and a sentence no
        // trigger matches: both settle at once without a model call.
        ai.submit(request("b2", &format!("{CLAIM} "), Trigger::Sentence));
        ai.submit(request("b3", "I went home.", Trigger::Sentence));
        assert!(wait_for(&events, feedback_for("b2")).await.is_empty());
        assert!(wait_for(&events, feedback_for("b3")).await.is_empty());
        settle().await;
        assert_eq!(model.turns.lock().unwrap().len(), 1);
        // The activity log tells a skip apart from a review that ran.
        let b1 = steps(&events, "b1");
        assert_eq!(
            b1.iter().map(|(s, _)| *s).collect::<Vec<_>>(),
            [
                ActivityStep::Queued,
                ActivityStep::Running,
                ActivityStep::Done
            ]
        );
        assert!(b1[0].1.contains("matched: statistic-word"), "{}", b1[0].1);
        assert!(b1[2].1.starts_with("1 card ·"), "{}", b1[2].1);
        assert_eq!(
            steps(&events, "b2"),
            [(ActivityStep::Skipped, "1 sentence already reviewed".into())]
        );
        assert_eq!(
            steps(&events, "b3"),
            [(
                ActivityStep::Skipped,
                "no trigger matched in 1 sentence".into()
            )]
        );
        // "Review this" reviews it again regardless.
        ai.submit(request("b4", CLAIM, Trigger::OnDemand));
        wait_for(&events, feedback_for("b4")).await;
        assert_eq!(model.turns.lock().unwrap().len(), 2);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn newer_text_supersedes_older_work_and_cancelled_work_says_nothing() {
        // Text without "now" never finishes; it can only be cancelled.
        let model = Scripted::new(|turn| {
            Box::pin(async move {
                if !turn.prompt.contains("now") {
                    std::future::pending::<()>().await;
                }
                call(&turn, "submit_review", json!({ "comments": [] }))
                    .await
                    .unwrap();
                done()
            })
        });
        let (ai, events) = test_ai_with(model.clone(), claims_only());
        ai.submit(request("b1", CLAIM, Trigger::Sentence));
        wait_for(&events, |e| {
            matches!(e, AiEvent::Status { running: 1, .. }).then_some(())
        })
        .await;
        ai.submit(request(
            "b1",
            &format!("{CLAIM} It is worse now than in 2019."),
            Trigger::Sentence,
        ));
        wait_for(&events, feedback_for("b1")).await;
        settle().await;
        assert_eq!(
            count(&events, |e| matches!(e, AiEvent::Feedback { .. })),
            1,
            "the superseded turn emits nothing"
        );
        // Closing a document cancels its running review silently too.
        ai.submit(request(
            "b9",
            "Everyone always agrees with the largest study.",
            Trigger::Sentence,
        ));
        for _ in 0..500 {
            if model.turns.lock().unwrap().len() == 3 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        ai.cancel_document("/essay.md");
        settle().await;
        assert_eq!(
            count(
                &events,
                |e| matches!(e, AiEvent::Feedback { block_id, .. } if block_id == "b9")
            ),
            0
        );
        assert_eq!(
            count(&events, |e| matches!(e, AiEvent::ProviderError { .. })),
            0
        );
        assert_eq!(model.turns.lock().unwrap().len(), 3);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn the_hourly_limit_holds_ambient_review_but_not_review_this() {
        let model = flags_claims();
        let mut s = claims_only();
        s.ambient.max_runs_per_hour = 1;
        let (ai, events) = test_ai_with(model.clone(), s);
        ai.submit(request("b1", CLAIM, Trigger::Sentence));
        wait_for(&events, feedback_for("b1")).await;
        ai.submit(request(
            "b2",
            "Teachers are three times more likely to burn out than ever.",
            Trigger::Sentence,
        ));
        wait_for(&events, paused(PauseReason::HourlyLimit)).await;
        ai.submit(request("b3", "In 2024, a survey of hospitals in Ohio found night nurses three times more likely to burn out.", Trigger::OnDemand));
        wait_for(&events, feedback_for("b3")).await;
        settle().await;
        assert_eq!(
            model.turns.lock().unwrap().len(),
            2,
            "b2 waits for the hour to roll over"
        );
        assert!(events
            .lock()
            .unwrap()
            .iter()
            .find_map(feedback_for("b2"))
            .is_none());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_spent_daily_budget_pauses_review() {
        let model = flags_claims();
        let mut s = claims_only();
        s.ambient.daily_token_budget = 100;
        let (ai, events) = test_ai_with(model.clone(), s);
        ai.submit(request("b1", CLAIM, Trigger::Sentence));
        wait_for(&events, feedback_for("b1")).await;
        ai.submit(request(
            "b2",
            "Most experts say interns are three times more likely to burn out.",
            Trigger::Sentence,
        ));
        wait_for(&events, paused(PauseReason::DailyBudget)).await;
        settle().await;
        assert_eq!(model.turns.lock().unwrap().len(), 1);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_rate_limited_provider_is_backed_off_and_the_block_settles() {
        let model = Scripted::new(|_| {
            Box::pin(async { Err::<ReviewOutput, _>(ModelError::RateLimited(Some(60_000))) })
        });
        let (ai, events) = test_ai_with(model.clone(), claims_only());
        ai.submit(request("b1", CLAIM, Trigger::Sentence));
        assert!(
            wait_for(&events, feedback_for("b1")).await.is_empty(),
            "the frontend hears the review ended"
        );
        wait_for(&events, |e| {
            matches!(e, AiEvent::ProviderError { .. }).then_some(())
        })
        .await;
        ai.submit(request(
            "b2",
            "Most experts say interns are three times more likely to burn out.",
            Trigger::Sentence,
        ));
        wait_for(&events, paused(PauseReason::ProviderBackoff)).await;
        settle().await;
        assert_eq!(model.turns.lock().unwrap().len(), 1);
    }
}
