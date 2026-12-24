//! Still's AI subsystem (ARCHITECTURE.md sections 7 to 13). No Tauri and no
//! UI: the app crate creates one `Ai` when AI is on and forwards commands.
//!
//! Types that cross to the frontend match `src/platform/commands.ts`:
//! structs are camelCase, and `AiEvent` is tagged by `type`.

mod anchors;
pub mod blocks;
mod feedback_store;
mod grounding;
mod harness;
mod local_chat;
pub mod memory;
pub mod preferences;
mod prefilter;
mod proposals;
pub mod providers;
mod research;
mod reviewers;
mod scheduler;
mod sentences;
pub mod signin;
mod util;
mod web;

use std::path::PathBuf;
use std::sync::{Arc, RwLock};

use serde::{Deserialize, Serialize};

pub use providers::{
    CancelToken, ModelError, ModelRef, ReviewModel, ReviewOutput, ReviewTurn, SecretStore, TurnTool,
};

pub type DocKey = String;
pub type FeedbackId = String;
pub type Result<T> = std::result::Result<T, Error>;

/// An error a command reports to the writer, in plain words.
#[derive(Debug, Clone, PartialEq)]
pub struct Error(pub String);

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for Error {}

impl From<std::io::Error> for Error {
    fn from(e: std::io::Error) -> Self {
        Error(e.to_string())
    }
}

pub(crate) fn err<T>(message: impl Into<String>) -> Result<T> {
    Err(Error(message.into()))
}

// Settings ------------------------------------------------------------------

/// The `ai` section of settings.json. Secrets are never here.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct AiSettings {
    pub enabled: bool,
    pub providers: Vec<ProviderSetting>,
    pub ambient_model: ModelRef,
    pub on_demand_model: ModelRef,
    pub reviewers: std::collections::BTreeMap<String, bool>,
    pub ambient: AmbientSettings,
    pub research: ResearchSettings,
    pub memory: MemorySettings,
}

impl AiSettings {
    pub fn reviewer_on(&self, id: &str) -> bool {
        self.reviewers.get(id).copied().unwrap_or(false)
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProviderSetting {
    pub id: String,
    pub kind: ProviderKind,
    #[serde(default)]
    pub auth: String,
    #[serde(default)]
    pub label: String,
    /// For OpenAI-compatible and Chat Completions servers.
    #[serde(default)]
    pub base_url: Option<String>,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "snake_case")]
pub enum ProviderKind {
    Anthropic,
    Openai,
    OpenaiCompatible,
    ChatCompletions,
    ChatgptSubscription,
    ClaudeSubscription,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct AmbientSettings {
    pub enabled: bool,
    pub max_runs_per_hour: u32,
    pub max_concurrent: u32,
    pub daily_token_budget: u64,
}

impl Default for AmbientSettings {
    fn default() -> Self {
        AmbientSettings {
            enabled: false,
            max_runs_per_hour: 30,
            max_concurrent: 2,
            daily_token_budget: 300_000,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ResearchSettings {
    pub enabled: bool,
    /// "none", "brave", "tavily", "exa" or "searxng".
    pub web_search: String,
    pub web_search_key: bool,
    pub web_search_url: String,
    pub max_researchers_at_once: u32,
}

impl Default for ResearchSettings {
    fn default() -> Self {
        ResearchSettings {
            enabled: false,
            web_search: "none".into(),
            web_search_key: false,
            web_search_url: String::new(),
            max_researchers_at_once: 3,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct MemorySettings {
    pub enabled: bool,
    pub learn_from_decisions: bool,
}

impl Default for MemorySettings {
    fn default() -> Self {
        MemorySettings {
            enabled: true,
            learn_from_decisions: true,
        }
    }
}

// Feedback ------------------------------------------------------------------

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    pub url: String,
    pub title: String,
    pub excerpt: String,
    pub stance: Stance,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Stance {
    Supports,
    Contradicts,
}

/// One margin card, as kept in `feedback/<hash>.json` (section 9).
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Feedback {
    pub id: FeedbackId,
    pub reviewer: String,
    pub kind: String,
    pub quote: String,
    pub before: String,
    pub after: String,
    pub comment: String,
    #[serde(default)]
    pub sources: Vec<Source>,
    pub confidence: f64,
    pub status: FeedbackStatus,
    pub created: String,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum FeedbackStatus {
    Open,
    Helpful,
    Dismissed,
}

/// What the writer did with a card; `Never` is "Don't flag this kind of
/// thing again".
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Decision {
    Helpful,
    Dismiss,
    Never,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ReviewContext {
    pub title: String,
    pub heading_path: Vec<String>,
    pub before: Vec<String>,
    pub after: Vec<String>,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Trigger {
    Sentence,
    Paragraph,
    OnDemand,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewRequest {
    pub doc: DocKey,
    pub block_id: String,
    pub markdown: String,
    pub text: String,
    pub trigger: Trigger,
    #[serde(default)]
    pub context: ReviewContext,
}

// Proposals -----------------------------------------------------------------

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BlockText {
    pub id: String,
    pub markdown: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProposalRequest {
    pub doc: DocKey,
    pub request_id: u64,
    pub instruction: String,
    pub blocks: Vec<BlockText>,
    #[serde(default)]
    pub selection: Option<String>,
    #[serde(default)]
    pub feedback_id: Option<FeedbackId>,
    #[serde(default)]
    pub context: ReviewContext,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Edit {
    pub block_id: String,
    pub before: String,
    pub after: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Proposal {
    pub id: String,
    pub edits: Vec<Edit>,
    pub note: Option<String>,
}

// Events --------------------------------------------------------------------

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PauseReason {
    HourlyLimit,
    DailyBudget,
    Offline,
    ProviderBackoff,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ActivityStep {
    Queued,
    Skipped,
    Running,
    Done,
    Failed,
    Cancelled,
}

/// Everything the frontend hears from `writer-ai`, on the Tauri event `ai`.
#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(
    tag = "type",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum AiEvent {
    /// New cards for a block. An empty list says the block's review ended.
    Feedback {
        doc: DocKey,
        block_id: String,
        items: Vec<Feedback>,
    },
    FeedbackRemoved {
        doc: DocKey,
        ids: Vec<FeedbackId>,
    },
    Proposal {
        doc: DocKey,
        request_id: u64,
        proposal: Proposal,
    },
    ProposalFailed {
        doc: DocKey,
        request_id: u64,
        message: String,
    },
    Status {
        running: usize,
        queued: usize,
        paused: Option<PauseReason>,
        runs_this_hour: usize,
        max_runs_per_hour: u32,
        tokens_today: u64,
        daily_token_budget: u64,
    },
    /// One reviewer's step on a block, for the developer activity log.
    /// `detail` is a short plain-words reason or result.
    Activity {
        doc: DocKey,
        block_id: String,
        reviewer: String,
        step: ActivityStep,
        detail: String,
    },
    ProviderError {
        provider: String,
        message: String,
    },
    Research {
        dossier: research::Dossier,
    },
}

pub type EventSink = Arc<dyn Fn(AiEvent) + Send + Sync>;

pub use research::{Dossier, ResearchContext};

// The Ai value ----------------------------------------------------------------

/// Where `writer-ai` keeps its files: the app data folder, and the library
/// (to tell which project a document belongs to).
#[derive(Clone, Debug)]
pub struct AiDirs {
    pub data: PathBuf,
    pub library: PathBuf,
}

/// State every part of the crate shares.
pub(crate) struct Ctx {
    pub dirs: AiDirs,
    pub settings: RwLock<AiSettings>,
    pub secrets: Arc<dyn SecretStore>,
    pub model: Arc<dyn ReviewModel>,
    pub events: EventSink,
    pub rt: tokio::runtime::Handle,
    pub feedback: feedback_store::FeedbackStore,
    pub prefs: preferences::Preferences,
    pub memory: memory::MemoryStore,
    pub web: web::Web,
}

impl Ctx {
    pub fn settings(&self) -> AiSettings {
        self.settings.read().unwrap().clone()
    }

    pub fn emit(&self, event: AiEvent) {
        (self.events)(event);
    }
}

pub struct Ai {
    ctx: Arc<Ctx>,
    scheduler: scheduler::Scheduler,
    research: research::Research,
}

impl Ai {
    /// Starts the AI subsystem on `model`: the app passes its one
    /// `providers::Router`, which "Test connection" shares while AI is off;
    /// tests pass a scripted model. `rt` runs Still's own network work (web
    /// tools, the scheduler); Nanocode gets a thread of its own.
    pub fn with_model(
        dirs: AiDirs,
        settings: AiSettings,
        secrets: Arc<dyn SecretStore>,
        model: Arc<dyn ReviewModel>,
        events: EventSink,
        rt: tokio::runtime::Handle,
    ) -> Result<Ai> {
        // Still's HTTP clients use rustls with Nanocode's crypto provider,
        // installed before the first client is built.
        nanocode_tls::install_default_rustls_crypto_provider();
        std::fs::create_dir_all(&dirs.data)?;
        let ctx = Arc::new(Ctx {
            feedback: feedback_store::FeedbackStore::new(dirs.data.join("feedback")),
            prefs: preferences::Preferences::new(dirs.data.join("preferences")),
            memory: memory::MemoryStore::new(dirs.data.join("memory"), dirs.library.clone()),
            web: web::Web::new(dirs.data.join("cache/web"), rt.clone()),
            dirs,
            settings: RwLock::new(settings),
            secrets,
            model,
            events,
            rt,
        });
        let scheduler = scheduler::Scheduler::start(ctx.clone());
        let research = research::Research::new(ctx.clone());
        Ok(Ai {
            ctx,
            scheduler,
            research,
        })
    }

    pub fn settings(&self) -> AiSettings {
        self.ctx.settings()
    }

    pub fn update_settings(&self, settings: AiSettings) {
        *self.ctx.settings.write().unwrap() = settings;
        self.scheduler.settings_changed();
    }

    /// Queues a review of one block (ambient or "Review this").
    pub fn submit(&self, req: ReviewRequest) {
        self.scheduler.submit(req);
    }

    /// Drops queued and running work for a document.
    pub fn cancel_document(&self, doc: &str) {
        self.scheduler.cancel_document(doc);
    }

    pub fn feedback(&self, doc: &str) -> Vec<Feedback> {
        self.ctx.feedback.list(doc)
    }

    /// Moves an untitled document's feedback to its path after its first save.
    pub fn adopt_feedback(&self, from: &str, to: &str) -> Result<()> {
        self.ctx.feedback.adopt(from, to)
    }

    /// Records the writer's decision on a card and learns from it.
    pub fn decide(&self, doc: &str, id: &str, decision: Decision) -> Result<()> {
        let Some(card) = self.ctx.feedback.decide(doc, id, decision)? else {
            return err("That card no longer exists.");
        };
        if self.ctx.settings().memory.learn_from_decisions {
            self.ctx.prefs.append(&[preferences::DecisionEntry {
                reviewer: card.reviewer,
                kind: card.kind,
                decision: match decision {
                    Decision::Helpful => "helpful",
                    Decision::Dismiss => "dismiss",
                    Decision::Never => "never",
                }
                .into(),
                doc: preferences::doc_hash(doc),
                at: util::now_ms(),
            }])?;
        }
        if decision != Decision::Helpful {
            self.ctx.emit(AiEvent::FeedbackRemoved {
                doc: doc.to_string(),
                ids: vec![id.to_string()],
            });
        }
        Ok(())
    }

    /// Logs decisions made outside a card: proposal change kinds and
    /// "Remember this?" answers.
    pub fn record(&self, doc: &str, entries: Vec<preferences::NewEntry>) -> Result<()> {
        let at = util::now_ms();
        let entries: Vec<_> = entries
            .into_iter()
            .map(|e| preferences::DecisionEntry {
                reviewer: e.reviewer,
                kind: e.kind,
                decision: e.decision,
                doc: preferences::doc_hash(doc),
                at,
            })
            .collect();
        self.ctx.prefs.append(&entries)
    }

    pub fn decisions(&self) -> Vec<preferences::DecisionEntry> {
        self.ctx.prefs.entries()
    }

    pub fn thresholds(&self) -> Vec<preferences::Threshold> {
        self.ctx.prefs.thresholds(&reviewers::base_confidences())
    }

    pub fn reset_threshold(&self, reviewer: &str, kind: &str) -> Result<()> {
        self.ctx.prefs.reset(reviewer, kind)
    }

    /// An on-demand edit (section 12); the answer arrives as an event.
    pub fn propose(&self, req: ProposalRequest) {
        proposals::start(self.ctx.clone(), req);
    }

    pub fn memory(&self) -> &memory::MemoryStore {
        &self.ctx.memory
    }

    pub fn research_start(&self, question: String, context: ResearchContext) -> Result<String> {
        self.research.start(question, context)
    }

    pub fn research_cancel(&self, id: &str) {
        self.research.cancel(id);
    }

    pub fn research_list(&self) -> Vec<Dossier> {
        self.research.list()
    }

    pub fn research_get(&self, id: &str) -> Option<Dossier> {
        self.research.get(id)
    }

    pub fn shutdown(self) {
        self.scheduler.shutdown();
        self.research.cancel_all();
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::sync::Mutex;

    pub type Events = Arc<Mutex<Vec<AiEvent>>>;

    /// Settings with AI, ambient review, Research and every reviewer on,
    /// on a provider the scripted model stands in for.
    pub fn test_settings() -> AiSettings {
        let provider = ProviderSetting {
            id: "p".into(),
            kind: ProviderKind::Anthropic,
            auth: "api_key".into(),
            label: "Test".into(),
            base_url: None,
        };
        let model = ModelRef {
            provider: "p".into(),
            model: "m".into(),
        };
        let mut s = AiSettings {
            enabled: true,
            providers: vec![provider],
            ambient_model: model.clone(),
            on_demand_model: model,
            ..Default::default()
        };
        s.ambient.enabled = true;
        s.research.enabled = true;
        for r in reviewers::all() {
            s.reviewers.insert(r.id.clone(), true);
        }
        s
    }

    pub struct NoSecrets;

    impl SecretStore for NoSecrets {
        fn get(&self, _: &str) -> Option<String> {
            None
        }
        fn set(&self, _: &str, _: &str) -> std::result::Result<(), String> {
            Ok(())
        }
        fn delete(&self, _: &str) -> std::result::Result<(), String> {
            Ok(())
        }
    }

    /// An `Ai` on the current runtime, in a fresh folder, with `model`.
    pub fn test_ai(model: Arc<dyn ReviewModel>) -> (Ai, Events) {
        test_ai_with(model, test_settings())
    }

    pub fn test_ai_with(model: Arc<dyn ReviewModel>, settings: AiSettings) -> (Ai, Events) {
        let root = std::env::temp_dir().join(util::new_id("writer-ai-test"));
        let dirs = AiDirs {
            data: root.join("data"),
            library: root.join("library"),
        };
        let events: Events = Arc::default();
        let sink = events.clone();
        let ai = Ai::with_model(
            dirs,
            settings,
            Arc::new(NoSecrets),
            model,
            Arc::new(move |e| sink.lock().unwrap().push(e)),
            tokio::runtime::Handle::current(),
        )
        .unwrap();
        (ai, events)
    }

    /// The first event `pick` accepts, waiting up to 10 seconds for it.
    pub async fn wait_for<T>(events: &Events, pick: impl Fn(&AiEvent) -> Option<T>) -> T {
        for _ in 0..1000 {
            if let Some(found) = events.lock().unwrap().iter().find_map(&pick) {
                return found;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        panic!("no such event; got {:#?}", events.lock().unwrap());
    }

    #[test]
    fn events_serialize_as_the_frontend_expects() {
        let e = AiEvent::Feedback {
            doc: "/a.md".into(),
            block_id: "k3f9".into(),
            items: vec![],
        };
        assert_eq!(
            serde_json::to_value(&e).unwrap(),
            serde_json::json!({ "type": "feedback", "doc": "/a.md", "blockId": "k3f9", "items": [] })
        );
        let e = AiEvent::Status {
            running: 1,
            queued: 0,
            paused: Some(PauseReason::HourlyLimit),
            runs_this_hour: 30,
            max_runs_per_hour: 30,
            tokens_today: 1200,
            daily_token_budget: 300_000,
        };
        assert_eq!(
            serde_json::to_value(&e).unwrap(),
            serde_json::json!({ "type": "status", "running": 1, "queued": 0, "paused": "hourly_limit",
                "runsThisHour": 30, "maxRunsPerHour": 30, "tokensToday": 1200, "dailyTokenBudget": 300000 })
        );
        let e = AiEvent::Activity {
            doc: "/a.md".into(),
            block_id: "k3f9".into(),
            reviewer: "claims".into(),
            step: ActivityStep::Skipped,
            detail: "no trigger matched".into(),
        };
        assert_eq!(
            serde_json::to_value(&e).unwrap(),
            serde_json::json!({ "type": "activity", "doc": "/a.md", "blockId": "k3f9", "reviewer": "claims",
                "step": "skipped", "detail": "no trigger matched" })
        );
    }

    #[test]
    fn cards_and_proposals_serialize_as_the_frontend_reads_them() {
        let card = Feedback {
            id: "f_1".into(),
            reviewer: "claims".into(),
            kind: "statistic".into(),
            quote: "q".into(),
            before: "b".into(),
            after: "a".into(),
            comment: "c".into(),
            sources: vec![Source {
                url: "u".into(),
                title: "t".into(),
                excerpt: "e".into(),
                stance: Stance::Contradicts,
            }],
            confidence: 0.5,
            status: FeedbackStatus::Open,
            created: "2026-12-22T00:00:00Z".into(),
        };
        // `Feedback` and `Proposal` in src/platform/commands.ts.
        assert_eq!(
            serde_json::to_value(&card).unwrap(),
            serde_json::json!({ "id": "f_1", "reviewer": "claims", "kind": "statistic", "quote": "q", "before": "b",
                "after": "a", "comment": "c", "sources": [{ "url": "u", "title": "t", "excerpt": "e", "stance": "contradicts" }],
                "confidence": 0.5, "status": "open", "created": "2026-12-22T00:00:00Z" })
        );
        let e = AiEvent::Proposal {
            doc: "/a.md".into(),
            request_id: 7,
            proposal: Proposal {
                id: "p_1".into(),
                edits: vec![Edit {
                    block_id: "k3f9".into(),
                    before: "x".into(),
                    after: "y".into(),
                }],
                note: None,
            },
        };
        assert_eq!(
            serde_json::to_value(&e).unwrap(),
            serde_json::json!({ "type": "proposal", "doc": "/a.md", "requestId": 7,
                "proposal": { "id": "p_1", "edits": [{ "blockId": "k3f9", "before": "x", "after": "y" }], "note": null } })
        );
        let e = AiEvent::FeedbackRemoved {
            doc: "/a.md".into(),
            ids: vec!["f_1".into()],
        };
        assert_eq!(
            serde_json::to_value(&e).unwrap(),
            serde_json::json!({ "type": "feedback_removed", "doc": "/a.md", "ids": ["f_1"] })
        );
        let e = AiEvent::ProposalFailed {
            doc: "/a.md".into(),
            request_id: 7,
            message: "m".into(),
        };
        assert_eq!(
            serde_json::to_value(&e).unwrap(),
            serde_json::json!({ "type": "proposal_failed", "doc": "/a.md", "requestId": 7, "message": "m" })
        );
        let e = AiEvent::ProviderError {
            provider: "P".into(),
            message: "m".into(),
        };
        assert_eq!(
            serde_json::to_value(&e).unwrap(),
            serde_json::json!({ "type": "provider_error", "provider": "P", "message": "m" })
        );
    }

    #[test]
    fn settings_read_the_frontend_shape_with_defaults() {
        let s: AiSettings = serde_json::from_value(serde_json::json!({
            "enabled": true,
            "providers": [{ "id": "p1", "kind": "openai_compatible", "auth": "none", "label": "Ollama", "baseUrl": "http://127.0.0.1:11434/v1" }],
            "ambientModel": { "provider": "p1", "model": "qwen3" },
            "reviewers": { "claims": true },
            "ambient": { "enabled": true }
        }))
        .unwrap();
        assert_eq!(s.providers[0].kind, ProviderKind::OpenaiCompatible);
        assert_eq!(s.ambient.max_runs_per_hour, 30);
        assert!(s.reviewer_on("claims") && !s.reviewer_on("reasoning"));
    }
}
