//! The model interface the rest of the crate uses (section 7), and the
//! router that sends each turn to Nanocode (`harness.rs`) or to Still's
//! own Chat Completions client (`local_chat.rs`) by provider.

use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{AiDirs, AiSettings, ProviderKind, ProviderSetting};

/// API keys, search keys and sign-in tokens. The app crate implements it
/// over a file only the writer's user can read; `writer-ai` never stores
/// secrets itself.
/// Accounts are `provider:<id>` and `search:<service>`.
pub trait SecretStore: Send + Sync {
    fn get(&self, account: &str) -> Option<String>;
    fn set(&self, account: &str, secret: &str) -> Result<(), String>;
    fn delete(&self, account: &str) -> Result<(), String>;
}

pub fn provider_account(id: &str) -> String {
    format!("provider:{id}")
}

pub fn search_account(service: &str) -> String {
    format!("search:{service}")
}

/// A provider and one of its models, as settings name them.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ModelRef {
    pub provider: String,
    pub model: String,
}

pub type ToolFuture<'a> = Pin<Box<dyn Future<Output = Result<Value, String>> + Send + 'a>>;

/// One of Still's tools for a turn. The harness registers it with
/// Nanocode; a scripted model calls it directly.
pub trait TurnTool: Send + Sync {
    fn name(&self) -> &str;
    fn description(&self) -> &str;
    /// JSON Schema of the arguments.
    fn parameters(&self) -> Value;
    /// The tool's reply to the model, or an error the model sees.
    fn call(&self, args: Value) -> ToolFuture<'_>;
}

/// One short-lived agent: instructions, one prompt, Still's tools.
#[derive(Clone)]
pub struct ReviewTurn {
    pub provider: ProviderSetting,
    pub model: String,
    pub instructions: String,
    pub prompt: String,
    pub tools: Vec<Arc<dyn TurnTool>>,
    /// The turn is cancelled after this long.
    pub timeout_secs: u64,
}

impl ReviewTurn {
    pub fn tool(&self, name: &str) -> Option<&Arc<dyn TurnTool>> {
        self.tools.iter().find(|t| t.name() == name)
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct ReviewOutput {
    pub final_message: String,
    /// Tokens the provider reported for the turn, input and output.
    pub tokens: u64,
}

#[derive(Clone, Debug, PartialEq)]
pub enum ModelError {
    Cancelled,
    /// The provider asked to slow down; retry after this long if it said.
    RateLimited(Option<u64>),
    /// The network or the server can't be reached.
    Offline(String),
    /// Missing key, unknown provider, or a setup the provider can't serve.
    NotConfigured(String),
    Provider(String),
}

impl std::fmt::Display for ModelError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Cancelled => f.write_str("Cancelled."),
            Self::RateLimited(_) => f.write_str("The provider asked Still to slow down."),
            Self::Offline(m) => write!(f, "Couldn't reach the provider: {m}"),
            Self::NotConfigured(m) | Self::Provider(m) => f.write_str(m),
        }
    }
}

/// Sorts a provider's error text into the kinds the scheduler acts on.
pub fn classify(message: String) -> ModelError {
    let lower = message.to_lowercase();
    if lower.contains("429")
        || lower.contains("rate limit")
        || lower.contains("rate_limit")
        || lower.contains("overloaded")
    {
        let retry = lower
            .split("retry-after")
            .nth(1)
            .and_then(|rest| {
                rest.split(|c: char| !c.is_ascii_digit())
                    .find(|s| !s.is_empty())
            })
            .and_then(|n| n.parse::<u64>().ok())
            .map(|s| s * 1000);
        ModelError::RateLimited(retry)
    } else if [
        "connection refused",
        "connect",
        "dns",
        "timed out",
        "network",
        "unreachable",
        "error sending request",
    ]
    .iter()
    .any(|w| lower.contains(w))
    {
        ModelError::Offline(message)
    } else {
        ModelError::Provider(message)
    }
}

/// Cancels a turn from the scheduler, across runtimes.
#[derive(Clone, Default)]
pub struct CancelToken(Arc<(AtomicBool, tokio::sync::Notify)>);

impl CancelToken {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn cancel(&self) {
        self.0 .0.store(true, Ordering::SeqCst);
        self.0 .1.notify_waiters();
    }

    pub fn is_cancelled(&self) -> bool {
        self.0 .0.load(Ordering::SeqCst)
    }

    /// Resolves once `cancel` is called.
    pub async fn cancelled(&self) {
        loop {
            let notified = self.0 .1.notified();
            if self.is_cancelled() {
                return;
            }
            notified.await;
        }
    }
}

pub type ModelFuture<'a> =
    Pin<Box<dyn Future<Output = Result<ReviewOutput, ModelError>> + Send + 'a>>;

pub trait ReviewModel: Send + Sync {
    // A boxed future so the trait can be used as `dyn ReviewModel`.
    fn review(&self, turn: ReviewTurn, cancel: CancelToken) -> ModelFuture<'_>;
}

/// The provider settings name, or why it can't be used.
pub fn resolve(
    settings: &AiSettings,
    model: &crate::providers::ModelRef,
) -> Result<ProviderSetting, ModelError> {
    if model.provider.is_empty() || model.model.is_empty() {
        return Err(ModelError::NotConfigured(
            "Choose a provider and a model in Settings › AI.".into(),
        ));
    }
    settings
        .providers
        .iter()
        .find(|p| p.id == model.provider)
        .cloned()
        .ok_or_else(|| {
            ModelError::NotConfigured(
                "The chosen provider was removed; choose another in Settings › AI.".into(),
            )
        })
}

/// Whether Still sends this model through its own Chat Completions
/// client, which serves only turns without tools.
pub fn uses_local_chat(provider: &ProviderSetting, model: &str) -> bool {
    match provider.kind {
        ProviderKind::ChatCompletions => true,
        // Pi picks the wire protocol from the model's name (section 13).
        ProviderKind::OpenaiCompatible => crate::harness::pi_routes_elsewhere(model),
        _ => false,
    }
}

/// Whether a turn with tools besides its `submit_*` tool can run here.
pub fn supports_tools(provider: &ProviderSetting, model: &str) -> bool {
    !uses_local_chat(provider, model)
}

/// Routes each turn by its provider.
pub struct Router {
    harness: crate::harness::Harness,
    local: crate::local_chat::LocalChat,
    secrets: Arc<dyn SecretStore>,
}

impl Router {
    pub fn new(dirs: &AiDirs, secrets: Arc<dyn SecretStore>, rt: tokio::runtime::Handle) -> Router {
        // Before the first HTTP client is built, whether or not AI is on.
        nanocode_tls::install_default_rustls_crypto_provider();
        Router {
            harness: crate::harness::Harness::new(
                dirs.data.join("nanocode"),
                secrets.clone(),
                rt.clone(),
            ),
            local: crate::local_chat::LocalChat::new(rt),
            secrets,
        }
    }
}

impl ReviewModel for Router {
    fn review(&self, turn: ReviewTurn, cancel: CancelToken) -> ModelFuture<'_> {
        let key = self.secrets.get(&provider_account(&turn.provider.id));
        Box::pin(async move {
            if uses_local_chat(&turn.provider, &turn.model) {
                self.local.review(turn, key, cancel).await
            } else {
                self.harness.review(turn, key, cancel).await
            }
        })
    }
}

/// Model names for a provider kind, small and fast ones first.
pub fn models(kind: ProviderKind) -> Vec<String> {
    crate::harness::models(kind)
}

/// "Test connection": one short request, reported in plain words. It needs
/// no running `Ai`, so it works while AI is off.
pub async fn test(
    client: &dyn ReviewModel,
    settings: &AiSettings,
    id: &str,
) -> Result<String, String> {
    let Some(provider) = settings.providers.iter().find(|p| p.id == id).cloned() else {
        return Err("That provider isn't set up.".into());
    };
    let model = [&settings.ambient_model, &settings.on_demand_model]
        .into_iter()
        .find(|m| m.provider == id && !m.model.is_empty())
        .map(|m| m.model.clone())
        .or_else(|| models(provider.kind).into_iter().next())
        .ok_or("Choose a model for this provider first.")?;
    let turn = ReviewTurn {
        provider,
        model: model.clone(),
        instructions: "You answer connection tests. Reply with the single word OK.".into(),
        prompt: "Reply with the single word OK.".into(),
        tools: vec![],
        timeout_secs: 60,
    };
    match client.review(turn, CancelToken::new()).await {
        Ok(out) if !out.final_message.trim().is_empty() => {
            Ok(format!("Connected. {model} answered."))
        }
        Ok(_) => Err(format!("{model} answered with nothing.")),
        Err(e) => Err(e.to_string()),
    }
}

/// A scripted `ReviewModel` for tests: a function plays each turn, calling
/// the turn's tools as a model would. No network.
#[cfg(test)]
pub(crate) mod script {
    use super::*;
    use std::sync::Mutex;

    type Play = dyn Fn(ReviewTurn) -> ModelFuture<'static> + Send + Sync;

    pub struct Scripted {
        play: Box<Play>,
        /// Every turn the model was given, in order.
        pub turns: Mutex<Vec<ReviewTurn>>,
    }

    impl Scripted {
        pub fn new(
            play: impl Fn(ReviewTurn) -> ModelFuture<'static> + Send + Sync + 'static,
        ) -> Arc<Scripted> {
            Arc::new(Scripted {
                play: Box::new(play),
                turns: Mutex::default(),
            })
        }
    }

    impl ReviewModel for Scripted {
        fn review(&self, turn: ReviewTurn, cancel: CancelToken) -> ModelFuture<'_> {
            self.turns.lock().unwrap().push(turn.clone());
            let played = (self.play)(turn);
            Box::pin(async move {
                tokio::select! {
                    out = played => if cancel.is_cancelled() { Err(ModelError::Cancelled) } else { out },
                    _ = cancel.cancelled() => Err(ModelError::Cancelled),
                }
            })
        }
    }

    /// Calls one of the turn's tools.
    pub async fn call(turn: &ReviewTurn, name: &str, args: Value) -> Result<Value, String> {
        turn.tool(name)
            .unwrap_or_else(|| panic!("the turn has no {name}"))
            .call(args)
            .await
    }

    pub fn done() -> Result<ReviewOutput, ModelError> {
        Ok(ReviewOutput {
            final_message: "done".into(),
            tokens: 100,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn errors_are_sorted_by_what_the_scheduler_does() {
        assert_eq!(
            classify("HTTP 429: retry-after: 12".into()),
            ModelError::RateLimited(Some(12_000))
        );
        assert!(matches!(
            classify("error sending request: connection refused".into()),
            ModelError::Offline(_)
        ));
        assert!(matches!(
            classify("invalid model".into()),
            ModelError::Provider(_)
        ));
    }

    #[tokio::test]
    async fn a_cancel_token_wakes_a_waiter() {
        let token = CancelToken::new();
        let waiter = tokio::spawn({
            let token = token.clone();
            async move { token.cancelled().await }
        });
        tokio::task::yield_now().await;
        token.cancel();
        waiter.await.unwrap();
        assert!(token.is_cancelled());
    }
}
