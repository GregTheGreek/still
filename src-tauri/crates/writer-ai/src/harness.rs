//! Nanocode, embedded (section 13). Only this file and `signin.rs` import it.
//!
//! Nanocode runs on its own executor on a dedicated thread; the rest of the
//! crate talks to it over Tokio channels. Each turn is a short-lived agent
//! with only Writer's tools, prompted once and dropped. Nanocode's
//! durability is its in-memory store, and its home is Writer's `nanocode/`
//! folder, so nothing it keeps outlives a turn or lands elsewhere.

use std::collections::HashMap;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use nanocode::pi::{OpenAiEndpoint, PiBuilder, PiHarness};
use nanocode::{
    ClaudeClient, ClaudeHarness, ClaudeModel, CodexHarness, FunctionHandler, FunctionTool,
    HarnessFamily, ModelSelection, Nanocode, OpenAi, Thinking, Tools,
};
use serde_json::Value;
use tokio::sync::{mpsc, oneshot};

use crate::providers::{
    classify, CancelToken, ModelError, ReviewOutput, ReviewTurn, SecretStore, TurnTool,
};
use crate::ProviderKind;

const ANTHROPIC_MESSAGES_URL: &str = "https://api.anthropic.com/v1/messages";

/// Whether Pi would send this model to Anthropic's or Google's endpoint
/// instead of the OpenAI-compatible server it was configured with: Pi picks
/// the wire protocol from the model's name.
pub fn pi_routes_elsewhere(model: &str) -> bool {
    !matches!(
        nanocode::pi::ProviderKind::for_model(model),
        nanocode::pi::ProviderKind::OpenAi
    )
}

/// Nanocode's model names for a provider kind, small and fast ones first.
pub fn models(kind: ProviderKind) -> Vec<String> {
    match kind {
        ProviderKind::Anthropic | ProviderKind::ClaudeSubscription => {
            let rank = |m: &str| {
                ["haiku", "sonnet", "opus"]
                    .iter()
                    .position(|w| m.contains(w))
                    .unwrap_or(3)
            };
            let mut names: Vec<String> = ClaudeModel::ALL
                .iter()
                .map(|m| m.as_str().to_string())
                .collect();
            names.sort_by_key(|m| rank(m));
            names
        }
        ProviderKind::Openai | ProviderKind::ChatgptSubscription => {
            nanocode::model_catalog(nanocode::ModelTransport::Native)
                .filter(|m| m.harness == HarnessFamily::Codex)
                .map(|m| m.id)
                .collect()
        }
        ProviderKind::OpenaiCompatible | ProviderKind::ChatCompletions => Vec::new(),
    }
}

struct Job {
    turn: ReviewTurn,
    key: Option<String>,
    /// For subscription providers, whose tokens Writer keeps in the Keychain.
    secrets: Arc<dyn SecretStore>,
    rt: tokio::runtime::Handle,
    cancel: CancelToken,
    reply: oneshot::Sender<Result<ReviewOutput, ModelError>>,
}

/// Writer's tools for each live session, by session id; each agent's tool
/// set is built from here when Nanocode creates it.
type Sessions = Arc<Mutex<HashMap<String, Vec<Arc<dyn TurnTool>>>>>;

pub struct Harness {
    home: PathBuf,
    secrets: Arc<dyn SecretStore>,
    rt: tokio::runtime::Handle,
    jobs: OnceLock<mpsc::UnboundedSender<Job>>,
}

impl Harness {
    pub fn new(
        home: PathBuf,
        secrets: Arc<dyn SecretStore>,
        rt: tokio::runtime::Handle,
    ) -> Harness {
        Harness {
            home,
            secrets,
            rt,
            jobs: OnceLock::new(),
        }
    }

    /// Runs one turn on the Nanocode thread, starting it on first use.
    pub async fn review(
        &self,
        turn: ReviewTurn,
        key: Option<String>,
        cancel: CancelToken,
    ) -> Result<ReviewOutput, ModelError> {
        let jobs = self.jobs.get_or_init(|| start(self.home.clone()));
        let (reply, answer) = oneshot::channel();
        jobs.send(Job {
            turn,
            key,
            secrets: self.secrets.clone(),
            rt: self.rt.clone(),
            cancel,
            reply,
        })
        .map_err(|_| ModelError::Provider("Writer's AI thread has stopped.".into()))?;
        answer.await.unwrap_or_else(|_| {
            Err(ModelError::Provider(
                "Writer's AI thread restarted during this request.".into(),
            ))
        })
    }
}

/// Starts the Nanocode thread. A panic inside Nanocode ends the executor,
/// is logged, and the thread starts a fresh one on the same queue.
fn start(home: PathBuf) -> mpsc::UnboundedSender<Job> {
    let _ = std::fs::create_dir_all(&home);
    std::env::set_var("NANOCODE_HOME", &home);
    let (tx, mut rx) = mpsc::unbounded_channel::<Job>();
    std::thread::Builder::new()
        .name("writer-ai-nanocode".into())
        .spawn(move || loop {
            match catch_unwind(AssertUnwindSafe(|| run(&mut rx, &home))) {
                Ok(()) => break,
                Err(_) => eprintln!("Writer: the AI thread panicked; starting it again"),
            }
        })
        .expect("start the AI thread");
    tx
}

fn run(rx: &mut mpsc::UnboundedReceiver<Job>, home: &Path) {
    let executor = match nanocode_executor::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        Ok(e) => e,
        Err(e) => {
            eprintln!("Writer: couldn't start Nanocode's executor: {e}");
            return;
        }
    };
    executor.block_on(async {
        let sessions: Sessions = Arc::default();
        let mut runtimes: HashMap<String, Nanocode> = HashMap::new();
        while let Some(job) = rx.recv().await {
            let key = fingerprint(&job);
            let runtime = match runtimes.get(&key) {
                Some(r) => r.clone(),
                None => match build(&job, &sessions, home).await {
                    Ok(r) => {
                        runtimes.insert(key, r.clone());
                        r
                    }
                    Err(e) => {
                        let _ = job.reply.send(Err(e));
                        continue;
                    }
                },
            };
            nanocode_executor::spawn(turn(runtime, sessions.clone(), job));
        }
        for runtime in runtimes.values() {
            let _ = runtime.shutdown().await;
        }
    });
}

/// One runtime per provider setup; a changed key or address builds anew.
fn fingerprint(job: &Job) -> String {
    let p = &job.turn.provider;
    let key = job
        .key
        .as_deref()
        .map(|k| crate::util::fnv1a64(k.as_bytes()))
        .unwrap_or(0);
    format!(
        "{}|{:?}|{}|{key:x}",
        p.id,
        p.kind,
        p.base_url.as_deref().unwrap_or("")
    )
}

/// Refuses the Claude harness's built-in WebSearch and WebFetch, which it
/// offers every direct-tools agent; Writer's own budgeted tools replace them.
struct DenyBuiltinWeb;

impl nanocode::claude::ClaudeToolHooks for DenyBuiltinWeb {
    fn before<'a>(
        &'a self,
        name: &'a str,
        _input: &'a Value,
        _invocation: &'a nanocode::claude::ClaudeToolInvocation,
    ) -> nanocode::claude::ClaudeHookFuture<'a, Result<nanocode::claude::ClaudeToolDecision, String>>
    {
        let decision = if matches!(name, "WebSearch" | "WebFetch") {
            nanocode::claude::ClaudeToolDecision::Deny(format!(
                "{name} is not available; use only the tools Writer listed."
            ))
        } else {
            nanocode::claude::ClaudeToolDecision::Allow
        };
        Box::pin(async move { Ok(decision) })
    }
}

struct Dispatch(Arc<dyn TurnTool>);

impl FunctionHandler for Dispatch {
    fn call<'a>(
        &'a self,
        _name: &'a str,
        input: Value,
        _context: nanocode::backend::ToolContext<'a>,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<Value, String>> + Send + 'a>>
    {
        self.0.call(input)
    }
}

fn not_configured(message: &str) -> ModelError {
    ModelError::NotConfigured(message.into())
}

async fn build(job: &Job, sessions: &Sessions, home: &Path) -> Result<Nanocode, ModelError> {
    let sessions = sessions.clone();
    let factory = move |handle: nanocode::agent::AgentHandle| {
        let tools = sessions
            .lock()
            .unwrap()
            .get(handle.session_id())
            .cloned()
            .unwrap_or_default();
        let mut builder = Tools::builder().without_defaults();
        for tool in tools {
            builder = builder.tool(FunctionTool::new(
                tool.name().to_string(),
                tool.description().to_string(),
                tool.parameters(),
                Arc::new(Dispatch(tool)),
            ));
        }
        builder.build()
    };
    let store = nanocode::durability::MemoryStore::new()
        .map_err(|e| ModelError::Provider(e.to_string()))?;
    let builder = Nanocode::builder()
        .tools_factory(factory)
        .without_cua()
        .runner_management(false)
        .durability(store)
        .workspace(home.to_path_buf())
        .thinking(Thinking::Low);
    let provider = &job.turn.provider;
    let key = job.key.clone();
    let claude = |client: ClaudeClient| {
        ClaudeHarness::new(client)
            .direct_tools_for(|_| true)
            .configure(|builder| Ok(builder.tool_hooks(Arc::new(DenyBuiltinWeb))))
    };
    let builder = match provider.kind {
        ProviderKind::Anthropic => {
            let key =
                key.ok_or_else(|| not_configured("Add an Anthropic API key in Settings › AI."))?;
            builder.claude(claude(ClaudeClient::with_api_key(
                ANTHROPIC_MESSAGES_URL,
                key,
            )))
        }
        // Writer's own sign-in (signin.rs); behind the subscription switch.
        ProviderKind::ClaudeSubscription => {
            let sub = crate::signin::claude(job.secrets.clone(), job.rt.clone())
                .map_err(ModelError::Provider)?;
            builder.claude(claude(ClaudeClient::subscription(
                ClaudeClient::http_client(),
                Arc::new(sub),
            )))
        }
        ProviderKind::ChatgptSubscription => {
            let sub = crate::signin::chatgpt(job.secrets.clone(), job.rt.clone())
                .await
                .map_err(ModelError::Provider)?;
            let auth = sub
                .authorization()
                .await
                .map_err(|_| not_configured("Sign in to ChatGPT again in Settings › AI."))?;
            let client = OpenAi::builder(auth)
                .build()
                .map_err(|e| ModelError::Provider(e.to_string()))?;
            builder.openai(CodexHarness::from(client).direct_tools_for(|_| true))
        }
        ProviderKind::Openai => {
            let key =
                key.ok_or_else(|| not_configured("Add an OpenAI API key in Settings › AI."))?;
            let client = OpenAi::builder(nanocode::codex::auth::OpenAiAuth::api_key(key))
                .build()
                .map_err(|e| ModelError::Provider(e.to_string()))?;
            builder.openai(CodexHarness::from(client).direct_tools_for(|_| true))
        }
        ProviderKind::OpenaiCompatible => {
            let base_url = provider
                .base_url
                .clone()
                .filter(|u| !u.trim().is_empty())
                .ok_or_else(|| not_configured("Add the server's address in Settings › AI."))?;
            builder.pi(PiHarness::new()
                .workspace(home.to_path_buf())
                .openai(OpenAiEndpoint {
                    base_url,
                    // Local servers ignore the key, but Pi sends one.
                    api_key: Some(key.unwrap_or_else(|| "local".into())),
                    subscription: false,
                    model_prefix: None,
                }))
        }
        ProviderKind::ChatCompletions => {
            return Err(not_configured(
                "This provider isn't available through Nanocode.",
            ));
        }
    };
    builder
        .build_async()
        .await
        .map_err(|e| ModelError::Provider(e.to_string()))
}

fn selection(turn: &ReviewTurn) -> ModelSelection {
    match turn.provider.kind {
        ProviderKind::Openai | ProviderKind::ChatgptSubscription => {
            ModelSelection::new(HarnessFamily::Codex, turn.model.clone())
        }
        ProviderKind::OpenaiCompatible | ProviderKind::ChatCompletions => {
            PiHarness::selection(turn.model.clone())
        }
        ProviderKind::Anthropic | ProviderKind::ClaudeSubscription => {
            ModelSelection::new(HarnessFamily::Claude, turn.model.clone())
        }
    }
}

/// Low thinking where the model offers it, else the lightest level it
/// does: Claude Haiku 4.5 accepts only none.
fn thinking(model: &ModelSelection) -> Thinking {
    let offered = nanocode::ModelInfo::of(model).efforts;
    let order = [
        Thinking::Low,
        Thinking::None,
        Thinking::Medium,
        Thinking::High,
    ];
    if offered.is_empty() {
        return Thinking::Low;
    }
    order
        .into_iter()
        .find(|t| offered.contains(t))
        .unwrap_or(offered[0])
}

async fn turn(runtime: Nanocode, sessions: Sessions, job: Job) {
    let Job {
        turn,
        cancel,
        reply,
        ..
    } = job;
    let session = uuid_like();
    sessions
        .lock()
        .unwrap()
        .insert(session.clone(), turn.tools.clone());
    let result = async {
        let (agent, _events) = runtime
            .spawn()
            .harness_model(selection(&turn))
            .instructions(turn.instructions.clone())
            .thinking(thinking(&selection(&turn)))
            .session_id(session.clone())
            .build()
            .await
            .map_err(|e| classify(e.to_string()))?;
        let running = agent
            .prompt(turn.prompt.clone())
            .await
            .map_err(|e| classify(e.to_string()))?;
        let control = running.control();
        let watcher = nanocode_executor::spawn({
            let cancel = cancel.clone();
            let control = control.clone();
            async move {
                cancel.cancelled().await;
                let _ = control.cancel().await;
            }
        });
        let outcome = nanocode_executor::timeout(
            Duration::from_secs(turn.timeout_secs.max(1)),
            running.result(),
        )
        .await;
        watcher.abort();
        match outcome {
            Ok(Ok(result)) => Ok(ReviewOutput {
                final_message: result.final_message().to_string(),
                tokens: result.usage().map(|u| u.total_tokens()).unwrap_or(0),
            }),
            Ok(Err(e)) => Err(classify(e.to_string())),
            Err(_) => {
                let _ = control.cancel().await;
                Err(ModelError::Provider(
                    "The model took too long to answer.".into(),
                ))
            }
        }
    }
    .await;
    sessions.lock().unwrap().remove(&session);
    let result = if cancel.is_cancelled() {
        Err(ModelError::Cancelled)
    } else {
        result
    };
    let _ = reply.send(result);
}

/// A session id in UUID form; Nanocode's stores expect one.
fn uuid_like() -> String {
    let a = crate::util::fnv1a64(crate::util::new_id("s").as_bytes());
    let b = crate::util::fnv1a64(&a.to_le_bytes()).wrapping_add(crate::util::now_ms());
    format!(
        "{:08x}-{:04x}-4{:03x}-8{:03x}-{:012x}",
        a >> 32,
        (a >> 16) & 0xffff,
        a & 0xfff,
        b >> 52,
        b & 0xffff_ffff_ffff
    )
}
