//! Phase 4 Nanocode spike (ARCHITECTURE.md section 13). Not part of the app.
//!
//! cargo run -p writer-ai --example spike -- claude            (ANTHROPIC_API_KEY, or a Claude Code login)
//! cargo run -p writer-ai --example spike -- delegate          (likewise)
//! cargo run -p writer-ai --example spike -- pi URL MODEL      (an OpenAI-compatible Responses server)
//! cargo run -p writer-ai --example spike -- pi-delegate URL MODEL
//!
//! The caller runs on Tokio, like Tauri. Nanocode runs on its own executor on a
//! dedicated thread; the two talk over Tokio channels only.

use std::{
    collections::HashMap,
    sync::{Arc, Mutex, OnceLock},
    time::Instant,
};

use nanocode::{
    pi::{OpenAiEndpoint, PiBuilder, PiHarness},
    tool_contract::JsonSchema,
    ClaudeClient, ClaudeHarness, Failure, FunctionTool, Nanocode, Thinking, Tools, TypedHandler,
};
use serde::Deserialize;
use serde_json::{json, Value};

type Error = Box<dyn std::error::Error + Send + Sync>;

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct Submission {
    comments: Vec<Comment>,
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[allow(dead_code)] // printed through Debug only
struct Comment {
    sentence: String,
    quote: String,
    kind: String,
    comment: String,
    confidence: f64,
}

#[derive(Default)]
struct Shared {
    submissions: Mutex<HashMap<String, Value>>,
    runtime: OnceLock<Nanocode>,
    child_model: OnceLock<nanocode::ModelSelection>,
}

struct SubmitReview(Arc<Shared>);

impl TypedHandler<Submission, serde_json::Error> for SubmitReview {
    async fn call(
        &self,
        args: Submission,
        context: nanocode::backend::ToolContext<'_>,
    ) -> Result<Value, serde_json::Error> {
        eprintln!(
            "[submit_review] session {} -> {args:?}",
            context.session_id()
        );
        self.0.submissions.lock().unwrap().insert(
            context.session_id().to_owned(),
            json!({ "comments": args.comments.len() }),
        );
        Ok(json!("Review received. Reply with the single word: done."))
    }

    fn failed(&self, error: serde_json::Error) -> Failure {
        Failure::Error(format!(
            "Invalid submit_review arguments: {error}. Fix them and call submit_review again."
        ))
    }
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct Delegate {
    part: String,
}

struct DelegateTask(Arc<Shared>);

impl TypedHandler<Delegate, serde_json::Error> for DelegateTask {
    async fn call(
        &self,
        args: Delegate,
        context: nanocode::backend::ToolContext<'_>,
    ) -> Result<Value, serde_json::Error> {
        eprintln!(
            "[delegate_task] parent {} on thread {:?} spawns a child for {:?}",
            context.session_id(),
            std::thread::current().name(),
            args.part
        );
        let runtime = self.0.runtime.get().expect("runtime set").clone();
        let model = self.0.child_model.get().expect("model set").clone();
        let answer: Result<String, Error> = async {
            let (child, _events) = runtime
                .spawn()
                .harness_model(model)
                .instructions(
                    "You answer one narrow research question in one sentence. Do not call tools.",
                )
                .build()
                .await?;
            let result = child.prompt(args.part).await?.result().await?;
            Ok(result.into_final_message())
        }
        .await;
        let text = match answer {
            Ok(text) => text,
            Err(error) => format!("child agent failed: {error}"),
        };
        eprintln!("[delegate_task] child answered: {text}");
        Ok(json!(format!("The helper found: {text}")))
    }

    fn failed(&self, error: serde_json::Error) -> Failure {
        Failure::Error(error.to_string())
    }
}

/// Refuses the Claude harness's built-in WebSearch and WebFetch, which it adds to every
/// direct-tools agent; Writer's own budgeted web tools replace them.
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
            eprintln!("[hook] denied {name}");
            nanocode::claude::ClaudeToolDecision::Deny(format!("{name} is not available here."))
        } else {
            nanocode::claude::ClaudeToolDecision::Allow
        };
        Box::pin(async move { Ok(decision) })
    }
}

enum Job {
    Prompt {
        instructions: String,
        prompt: String,
        model: nanocode::ModelSelection,
        reply: tokio::sync::oneshot::Sender<Result<String, String>>,
    },
}

fn start_thread(
    build: impl FnOnce(Arc<Shared>) -> Result<nanocode::NanocodeBuilder, Error> + Send + 'static,
) -> tokio::sync::mpsc::UnboundedSender<Job> {
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<Job>();
    std::thread::Builder::new()
        .name("writer-ai-nanocode".into())
        .spawn(move || {
            let executor = nanocode_executor::Builder::new_current_thread()
                .enable_all()
                .build()
                .expect("executor");
            executor.block_on(async move {
                let shared = Arc::new(Shared::default());
                let runtime = build(shared.clone())
                    .expect("builder")
                    .build_async()
                    .await
                    .expect("runtime");
                let _ = shared.runtime.set(runtime.clone());
                while let Some(job) = rx.recv().await {
                    let Job::Prompt {
                        instructions,
                        prompt,
                        model,
                        reply,
                    } = job;
                    let runtime = runtime.clone();
                    let shared = shared.clone();
                    let _ = shared.child_model.set(model.clone());
                    // Each review runs as its own task so several can be in flight.
                    nanocode_executor::spawn(async move {
                        let outcome: Result<String, Error> = async {
                            let started = Instant::now();
                            let (agent, _events) = runtime
                                .spawn()
                                .harness_model(model)
                                .instructions(instructions)
                                .thinking(Thinking::Low)
                                .build()
                                .await?;
                            let session = agent.session_id().to_owned();
                            let result = agent.prompt(prompt).await?.result().await?;
                            let submitted = shared.submissions.lock().unwrap().remove(&session);
                            Ok(format!(
                                "final message {:?}; submit_review {:?}; usage {:?}; {:.1}s",
                                result.final_message(),
                                submitted,
                                result.usage(),
                                started.elapsed().as_secs_f64()
                            ))
                        }
                        .await;
                        let _ = reply.send(outcome.map_err(|error| error.to_string()));
                    });
                }
                let _ = runtime.shutdown().await;
            });
        })
        .expect("thread");
    tx
}

fn tools(shared: &Arc<Shared>) -> Result<Tools, Error> {
    Ok(Tools::builder()
        .without_defaults()
        .tool(FunctionTool::typed(
            "submit_review",
            "Submit this review's comments. Call exactly once; an empty list is fine.",
            SubmitReview(shared.clone()),
        ))
        .tool(FunctionTool::typed(
            "delegate_task",
            "Hand one narrower research question to a helper and get its answer.",
            DelegateTask(shared.clone()),
        ))
        .build()?)
}

const REVIEW_INSTRUCTIONS: &str = "You read one passage of a draft. Find claims a careful reader would want supported. \
Quote the passage exactly. End by calling submit_review exactly once with { comments: [{ sentence, quote, kind, comment, confidence }] }.";

const PASSAGE: &str = "Review this block.\n[#k3f9.1] Remote workers are three times more likely to burn out than office workers.\n[#k3f9.2] I started working from home in 2021.";

const DELEGATE_INSTRUCTIONS: &str = "You are a researcher. Use delegate_task once for the narrower part, then call submit_review with an empty comments list, then reply with one line summarising the helper's answer.";

const DELEGATE_PROMPT: &str = "Question: why do sourdough breads keep longer than yeasted breads? Delegate the narrower part: 'Which acids does sourdough fermentation produce?'";

#[tokio::main(flavor = "multi_thread", worker_threads = 2)]
async fn main() -> Result<(), Error> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mode = args.first().map(String::as_str).unwrap_or("claude");
    let (jobs, instructions, prompt, model) = match mode {
        "claude" | "delegate" => {
            // Without ANTHROPIC_API_KEY, Nanocode's default client uses the Claude Code
            // subscription login from the macOS Keychain.
            let key = std::env::var("ANTHROPIC_API_KEY").ok();
            // SPIKE_CLAUDE_URL points the harness at a capture server to inspect requests.
            let url = std::env::var("SPIKE_CLAUDE_URL")
                .unwrap_or_else(|_| "https://api.anthropic.com/v1/messages".into());
            let jobs = start_thread(move |shared| {
                let client = match key {
                    Some(key) => ClaudeClient::with_api_key(url, key),
                    None => ClaudeClient::default(),
                };
                Ok(Nanocode::builder()
                    .claude(
                        ClaudeHarness::new(client)
                            .direct_tools_for(|_| true)
                            .configure(|builder| Ok(builder.tool_hooks(Arc::new(DenyBuiltinWeb)))),
                    )
                    .tools(tools(&shared)?)
                    .without_cua()
                    .runner_management(false)
                    .durability(nanocode::durability::MemoryStore::new()?))
            });
            let model = nanocode::ModelSelection::new(
                nanocode::BackendId::new("claude"),
                std::env::var("SPIKE_MODEL").unwrap_or_else(|_| "claude-haiku-5-5".into()),
            );
            if mode == "claude" {
                (
                    jobs,
                    REVIEW_INSTRUCTIONS.to_owned(),
                    PASSAGE.to_owned(),
                    model,
                )
            } else {
                (
                    jobs,
                    DELEGATE_INSTRUCTIONS.to_owned(),
                    DELEGATE_PROMPT.to_owned(),
                    model,
                )
            }
        }
        "pi" | "pi-delegate" => {
            let base = args.get(1).cloned().ok_or("pi needs URL MODEL")?;
            let model = args.get(2).cloned().ok_or("pi needs URL MODEL")?;
            let jobs = start_thread(move |shared| {
                let harness = PiHarness::new().openai(OpenAiEndpoint {
                    base_url: base,
                    api_key: Some("local".into()),
                    subscription: false,
                    model_prefix: None,
                });
                Ok(Nanocode::builder()
                    .pi(harness)
                    .tools(tools(&shared)?)
                    .without_cua()
                    .runner_management(false)
                    .durability(nanocode::durability::MemoryStore::new()?))
            });
            if mode == "pi" {
                (
                    jobs,
                    REVIEW_INSTRUCTIONS.to_owned(),
                    PASSAGE.to_owned(),
                    PiHarness::selection(model),
                )
            } else {
                (
                    jobs,
                    DELEGATE_INSTRUCTIONS.to_owned(),
                    DELEGATE_PROMPT.to_owned(),
                    PiHarness::selection(model),
                )
            }
        }
        other => return Err(format!("unknown mode {other}").into()),
    };
    let (reply, answer) = tokio::sync::oneshot::channel();
    jobs.send(Job::Prompt {
        instructions,
        prompt,
        model,
        reply,
    })
    .map_err(|_| "nanocode thread gone")?;
    match answer.await? {
        Ok(text) => println!("OK {text}"),
        Err(error) => println!("ERR {error}"),
    }
    Ok(())
}
