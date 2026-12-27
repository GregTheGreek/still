//! Subscription sign-in inside Still (section 13), through Nanocode's own
//! flows: Claude's browser sign-in (PKCE, finished by a short-lived
//! listener on this Mac's loopback address) and ChatGPT's device code.
//! Tokens live only in the app's `SecretStore`: this module implements Nanocode's two subscription host traits over it.
//! Still never reads another app's sign-in.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use nanocode::claude::subscription::{
    ClaudeLoginMode, ClaudeSubscription, ClaudeSubscriptionCommit, ClaudeSubscriptionConfig,
    ClaudeSubscriptionHost, ClaudeSubscriptionHostError, ClaudeSubscriptionHttpRequest,
    ClaudeSubscriptionHttpResponse, ClaudeSubscriptionStatus, ClaudeSubscriptionStoreValue,
};
use nanocode::claude::ClaudeAuthFuture;
use nanocode::codex::auth::{
    ChatGptLoginStatus, ChatGptSubscription, ChatGptSubscriptionHost, SubscriptionCommit,
    SubscriptionFuture, SubscriptionHostError, SubscriptionHttpRequest, SubscriptionHttpResponse,
    SubscriptionStoreValue,
};
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::oneshot;

use crate::providers::SecretStore;
use crate::ProviderKind;

/// The secret store accounts holding each subscription's tokens.
pub const CLAUDE_ACCOUNT: &str = "subscription:claude";
pub const CHATGPT_ACCOUNT: &str = "subscription:chatgpt";
/// How long Still waits for the writer to finish in the browser: as long as
/// a Claude login lasts, since a first sign-in at claude.ai can take a while.
const WAIT: Duration = Duration::from_secs(15 * 60);
const HTTP_TIMEOUT: Duration = Duration::from_secs(30);

/// How a sign-in continues, for the Settings window.
#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(
    tag = "method",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum SignInStart {
    /// The browser opened at `url`. With `paste`, the page shows a code to
    /// paste into Still; otherwise Still finishes by itself.
    Browser { url: String, paste: bool },
    /// Enter `user_code` at `verification_url`.
    DeviceCode {
        verification_url: String,
        user_code: String,
    },
}

// The secret store as Nanocode's compare-and-swap store ------------------------------

/// What one stored secret holds: Nanocode's payload and a revision.
#[derive(Serialize, Deserialize)]
struct Stored {
    revision: u64,
    payload: String,
}

/// Serializes every compare-and-swap in this process.
static STORE: Mutex<()> = Mutex::new(());

#[derive(Clone)]
struct Host {
    secrets: Arc<dyn SecretStore>,
    rt: tokio::runtime::Handle,
    http: reqwest::Client,
}

impl Host {
    fn new(secrets: Arc<dyn SecretStore>, rt: tokio::runtime::Handle) -> Host {
        // Sign-in works while AI is off.
        nanocode_tls::install_default_rustls_crypto_provider();
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .user_agent(if cfg!(target_os = "macos") {
                "Still (macOS writing app)"
            } else {
                "Still (Linux writing app)"
            })
            .build()
            .unwrap_or_default();
        Host { secrets, rt, http }
    }

    fn load(&self, account: &str) -> (u64, Option<String>) {
        let _guard = STORE.lock().unwrap();
        match self
            .secrets
            .get(account)
            .and_then(|s| serde_json::from_str::<Stored>(&s).ok())
        {
            Some(s) => (s.revision, Some(s.payload)),
            None => (0, None),
        }
    }

    /// `Ok(next)` when stored, `Err(current)` when the revision moved.
    fn swap(
        &self,
        account: &str,
        expected: u64,
        payload: &str,
    ) -> Result<Result<u64, u64>, String> {
        let _guard = STORE.lock().unwrap();
        let current = self
            .secrets
            .get(account)
            .and_then(|s| serde_json::from_str::<Stored>(&s).ok())
            .map_or(0, |s| s.revision);
        if current != expected {
            return Ok(Err(current));
        }
        let next = current + 1;
        let stored = serde_json::to_string(&Stored {
            revision: next,
            payload: payload.to_string(),
        })
        .map_err(|e| e.to_string())?;
        self.secrets.set(account, &stored)?;
        Ok(Ok(next))
    }

    /// Sends a request on Still's runtime; Nanocode's executor isn't Tokio.
    async fn send(
        &self,
        request: reqwest::RequestBuilder,
        limit: usize,
    ) -> Result<(u16, String), String> {
        self.rt
            .spawn(async move {
                let response = request.send().await.map_err(|e| e.to_string())?;
                let status = response.status().as_u16();
                let bytes = response.bytes().await.map_err(|e| e.to_string())?;
                if bytes.len() > limit {
                    return Err("The sign-in server's answer was too large.".to_string());
                }
                Ok((status, String::from_utf8_lossy(&bytes).into_owned()))
            })
            .await
            .map_err(|e| e.to_string())?
    }

    fn method(name: &str) -> reqwest::Method {
        reqwest::Method::from_bytes(name.as_bytes()).unwrap_or(reqwest::Method::POST)
    }
}

impl ClaudeSubscriptionHost for Host {
    fn load<'a>(
        &'a self,
        key: &'a str,
    ) -> ClaudeAuthFuture<'a, Result<ClaudeSubscriptionStoreValue, ClaudeSubscriptionHostError>>
    {
        let (revision, payload) = Host::load(self, key);
        Box::pin(async move { Ok(ClaudeSubscriptionStoreValue { revision, payload }) })
    }

    fn compare_and_swap<'a>(
        &'a self,
        key: &'a str,
        expected_revision: u64,
        payload: &'a str,
    ) -> ClaudeAuthFuture<'a, Result<ClaudeSubscriptionCommit, ClaudeSubscriptionHostError>> {
        let result = match self.swap(key, expected_revision, payload) {
            Ok(Ok(next)) => Ok(ClaudeSubscriptionCommit::Committed(next)),
            Ok(Err(current)) => Ok(ClaudeSubscriptionCommit::Conflict(current)),
            Err(_) => Err(ClaudeSubscriptionHostError),
        };
        Box::pin(async move { result })
    }

    fn request(
        &self,
        request: ClaudeSubscriptionHttpRequest,
    ) -> ClaudeAuthFuture<'_, Result<ClaudeSubscriptionHttpResponse, ClaudeSubscriptionHostError>>
    {
        let mut builder = self
            .http
            .request(Host::method(request.method()), request.url())
            .header("content-type", request.content_type())
            .body(request.body().to_string())
            .timeout(Duration::from_millis(request.timeout_millis()));
        for (name, value) in request.headers() {
            builder = builder.header(name.as_str(), value.as_bytes());
        }
        let limit = request.max_response_bytes();
        Box::pin(async move {
            let (status, body) = self
                .send(builder, limit)
                .await
                .map_err(|_| ClaudeSubscriptionHostError)?;
            Ok(ClaudeSubscriptionHttpResponse { status, body })
        })
    }
}

impl ChatGptSubscriptionHost for Host {
    fn load<'a>(
        &'a self,
        key: &'a str,
    ) -> SubscriptionFuture<'a, Result<SubscriptionStoreValue, SubscriptionHostError>> {
        let (revision, payload) = Host::load(self, key);
        Box::pin(async move { Ok(SubscriptionStoreValue { revision, payload }) })
    }

    fn compare_and_swap<'a>(
        &'a self,
        key: &'a str,
        expected_revision: u64,
        payload: &'a str,
    ) -> SubscriptionFuture<'a, Result<SubscriptionCommit, SubscriptionHostError>> {
        let result = match self.swap(key, expected_revision, payload) {
            Ok(Ok(next)) => Ok(SubscriptionCommit::Committed(next)),
            Ok(Err(current)) => Ok(SubscriptionCommit::Conflict(current)),
            Err(e) => Err(SubscriptionHostError::new(e)),
        };
        Box::pin(async move { result })
    }

    fn request<'a>(
        &'a self,
        request: SubscriptionHttpRequest,
    ) -> SubscriptionFuture<'a, Result<SubscriptionHttpResponse, SubscriptionHostError>> {
        let builder = self
            .http
            .request(Host::method(request.method()), request.url())
            .header("content-type", request.content_type())
            .body(request.body().to_string())
            .timeout(HTTP_TIMEOUT);
        let limit = request.max_response_bytes();
        Box::pin(async move {
            let (status, body) = self
                .send(builder, limit)
                .await
                .map_err(SubscriptionHostError::new)?;
            Ok(SubscriptionHttpResponse { status, body })
        })
    }
}

/// The Claude subscription the harness signs requests with.
pub(crate) fn claude(
    secrets: Arc<dyn SecretStore>,
    rt: tokio::runtime::Handle,
) -> Result<ClaudeSubscription, String> {
    ClaudeSubscription::new(
        Arc::new(Host::new(secrets, rt)),
        CLAUDE_ACCOUNT,
        ClaudeSubscriptionConfig::default(),
    )
    .map_err(|e| e.to_string())
}

/// The ChatGPT subscription the harness signs requests with.
pub(crate) async fn chatgpt(
    secrets: Arc<dyn SecretStore>,
    rt: tokio::runtime::Handle,
) -> Result<ChatGptSubscription, String> {
    ChatGptSubscription::open(Host::new(secrets, rt), CHATGPT_ACCOUNT, None)
        .await
        .map_err(|e| e.to_string())
}

// Sign-in -----------------------------------------------------------------------------

/// The callback address the browser reached, and where `finish` sends how
/// the sign-in ended, for the page the browser is waiting on.
type Callback = (String, oneshot::Sender<Result<(), String>>);

/// A Claude sign-in waiting for the browser.
struct Pending {
    /// The callback from the loopback listener.
    callback: Option<oneshot::Receiver<Callback>>,
    listener: Option<tokio::task::JoinHandle<()>>,
}

/// Sign-in and sign-out for both subscriptions. Works while AI is off.
pub struct SignIn {
    secrets: Arc<dyn SecretStore>,
    rt: tokio::runtime::Handle,
    pending: Mutex<Option<Pending>>,
    /// Bumped by every start and cancel, so an older wait gives up.
    generation: AtomicU64,
}

fn plain(e: impl std::fmt::Display) -> String {
    format!("Sign-in didn't work: {e}.")
}

fn kind_name(kind: ProviderKind) -> Result<&'static str, String> {
    match kind {
        ProviderKind::ClaudeSubscription => Ok("Claude"),
        ProviderKind::ChatgptSubscription => Ok("ChatGPT"),
        _ => Err("This provider uses an API key, not sign-in.".into()),
    }
}

/// The page the browser shows after Claude's redirect: "Connected" drawn by
/// hand, or "Not yet" when the redirect carries an error or the sign-in
/// then `failed`, then a link that brings Still to the front through its
/// `still://` scheme.
fn callback_page(path: &str, failed: Option<&str>) -> String {
    let reason = if path.contains("error=access_denied") {
        Some("You cancelled the sign-in, so Still isn’t connected to Claude.")
    } else if path.contains("error=") {
        Some("Claude didn’t finish the sign-in. Start again from Settings › AI in Still.")
    } else {
        failed
    };
    let (state, title) = match reason {
        None => ("ok", "Connected to Still"),
        Some(_) => ("no", "Not connected to Still"),
    };
    include_str!("signin.html")
        .replace("%STATE%", state)
        .replace("%TITLE%", title)
        // The reason can quote Claude's server, so it goes in as text.
        .replace(
            "%REASON%",
            &reason
                .unwrap_or("")
                .replace('&', "&amp;")
                .replace('<', "&lt;")
                .replace('>', "&gt;"),
        )
}

/// Passes on the full callback address of the browser's one request to the
/// loopback address, and answers it once the sign-in has finished.
async fn listen(listener: tokio::net::TcpListener, port: u16, done: oneshot::Sender<Callback>) {
    while let Ok((mut stream, _)) = listener.accept().await {
        let mut buf = vec![0u8; 8192];
        let n = stream.read(&mut buf).await.unwrap_or(0);
        let request = String::from_utf8_lossy(&buf[..n]);
        let path = request
            .lines()
            .next()
            .and_then(|l| l.split_whitespace().nth(1))
            .unwrap_or("")
            .to_string();
        if !path.starts_with("/callback") {
            let _ = stream
                .write_all(
                    b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                )
                .await;
            continue;
        }
        let (tx, rx) = oneshot::channel();
        let stopped = || "Still stopped waiting for this sign-in. Start again from Settings › AI.";
        let outcome = match done.send((format!("http://localhost:{port}{path}"), tx)) {
            Ok(()) => rx.await.unwrap_or_else(|_| Err(stopped().into())),
            Err(_) => Err(stopped().into()),
        };
        let body = callback_page(&path, outcome.err().as_deref());
        let reply = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        let _ = stream.write_all(reply.as_bytes()).await;
        return;
    }
}

impl SignIn {
    pub fn new(secrets: Arc<dyn SecretStore>, rt: tokio::runtime::Handle) -> SignIn {
        SignIn {
            secrets,
            rt,
            pending: Mutex::new(None),
            generation: AtomicU64::new(0),
        }
    }

    fn drop_pending(&self) {
        if let Some(Pending {
            listener: Some(task),
            ..
        }) = self.pending.lock().unwrap().take()
        {
            task.abort();
        }
    }

    /// Starts a sign-in; the caller opens the browser at the returned address.
    pub async fn start(&self, kind: ProviderKind) -> Result<SignInStart, String> {
        kind_name(kind)?;
        self.generation.fetch_add(1, Ordering::SeqCst);
        self.drop_pending();
        if kind == ProviderKind::ChatgptSubscription {
            let sub = chatgpt(self.secrets.clone(), self.rt.clone())
                .await
                .map_err(plain)?;
            return match sub.start_login().await.map_err(plain)? {
                ChatGptLoginStatus::Pending {
                    verification_url,
                    user_code,
                    ..
                } => Ok(SignInStart::DeviceCode {
                    verification_url,
                    user_code,
                }),
                _ => Err("ChatGPT didn't give a sign-in code. Try again.".into()),
            };
        }
        let sub = claude(self.secrets.clone(), self.rt.clone())?;
        // A loopback listener lets Still finish by itself; without one,
        // the page shows a code to paste.
        let bound = self
            .rt
            .spawn(tokio::net::TcpListener::bind("127.0.0.1:0"))
            .await
            .map_err(plain)?;
        let (mode, pending) = match bound
            .ok()
            .and_then(|l| Some((l.local_addr().ok()?.port(), l)))
        {
            Some((port, listener)) => {
                let (tx, rx) = oneshot::channel();
                let task = self.rt.spawn(listen(listener, port, tx));
                let mode = ClaudeLoginMode::Callback {
                    redirect_uri: format!("http://localhost:{port}/callback"),
                };
                (
                    mode,
                    Pending {
                        callback: Some(rx),
                        listener: Some(task),
                    },
                )
            }
            None => (
                ClaudeLoginMode::Manual,
                Pending {
                    callback: None,
                    listener: None,
                },
            ),
        };
        let paste = matches!(mode, ClaudeLoginMode::Manual);
        let login = match sub.begin_login(mode).await {
            Ok(login) => login,
            Err(e) => {
                if let Some(task) = pending.listener {
                    task.abort();
                }
                return Err(plain(e));
            }
        };
        *self.pending.lock().unwrap() = Some(pending);
        Ok(SignInStart::Browser {
            url: login.authorization_url,
            paste,
        })
    }

    /// Finishes a sign-in: with the pasted `code`, or by waiting for the
    /// browser (Claude's redirect, or ChatGPT's approval) for up to five
    /// minutes.
    pub async fn finish(&self, kind: ProviderKind, code: &str) -> Result<(), String> {
        let name = kind_name(kind)?;
        let generation = self.generation.load(Ordering::SeqCst);
        let cancelled = || format!("{name} sign-in was cancelled.");
        let timed_out = format!(
            "{name} sign-in timed out after fifteen minutes. Start again when you're ready."
        );
        if kind == ProviderKind::ChatgptSubscription {
            let sub = chatgpt(self.secrets.clone(), self.rt.clone())
                .await
                .map_err(plain)?;
            let end = tokio::time::Instant::now() + WAIT;
            loop {
                if self.generation.load(Ordering::SeqCst) != generation {
                    return Err(cancelled());
                }
                if tokio::time::Instant::now() >= end {
                    return Err(timed_out);
                }
                match sub.status().await.map_err(plain)? {
                    ChatGptLoginStatus::Authenticated { .. } => return Ok(()),
                    ChatGptLoginStatus::Pending { poll_after_ms, .. } => {
                        tokio::time::sleep(Duration::from_millis(
                            poll_after_ms.clamp(1000, 10_000) as u64,
                        ))
                        .await;
                    }
                    ChatGptLoginStatus::Expired => {
                        return Err("The ChatGPT code expired. Start again.".into())
                    }
                    ChatGptLoginStatus::SignedOut => return Err(cancelled()),
                }
            }
        }
        if !code.trim().is_empty() {
            self.drop_pending();
            return self.complete_claude(code.trim(), generation).await;
        }
        let rx = self
            .pending
            .lock()
            .unwrap()
            .as_mut()
            .and_then(|p| p.callback.take());
        let Some(rx) = rx else {
            return Err("Start the Claude sign-in again.".into());
        };
        let (url, reply) = match tokio::time::timeout(WAIT, rx).await {
            Err(_) => {
                self.drop_pending();
                return Err(timed_out);
            }
            Ok(Err(_)) => return Err(cancelled()),
            Ok(Ok(callback)) => callback,
        };
        // The browser's page waits for this, so it says "Connected" only
        // once the sign-in is stored.
        let result = self.complete_claude(&url, generation).await;
        let _ = reply.send(result.clone());
        result
    }

    /// Exchanges Claude's code, from the redirect or pasted, for tokens.
    async fn complete_claude(&self, answer: &str, generation: u64) -> Result<(), String> {
        let cancelled = || "Claude sign-in was cancelled.".to_string();
        if self.generation.load(Ordering::SeqCst) != generation {
            return Err(cancelled());
        }
        if answer.contains("error=") {
            return Err(if answer.contains("access_denied") {
                cancelled()
            } else {
                "Claude refused the sign-in.".into()
            });
        }
        let sub = claude(self.secrets.clone(), self.rt.clone())?;
        match sub.complete_login(answer).await.map_err(plain)? {
            ClaudeSubscriptionStatus::Authenticated { .. } => Ok(()),
            ClaudeSubscriptionStatus::AccountOnHold => {
                Err("Claude says this account is on hold.".into())
            }
            _ => Err("Claude didn't finish the sign-in. Start again.".into()),
        }
    }

    /// Stops waiting for a sign-in.
    pub fn cancel(&self) {
        self.generation.fetch_add(1, Ordering::SeqCst);
        self.drop_pending();
    }

    pub async fn signed_in(&self, kind: ProviderKind) -> bool {
        match kind {
            ProviderKind::ClaudeSubscription => match claude(self.secrets.clone(), self.rt.clone())
            {
                Ok(sub) => matches!(
                    sub.status().await,
                    Ok(ClaudeSubscriptionStatus::Authenticated { .. })
                ),
                Err(_) => false,
            },
            ProviderKind::ChatgptSubscription => {
                match chatgpt(self.secrets.clone(), self.rt.clone()).await {
                    Ok(sub) => matches!(
                        sub.status().await,
                        Ok(ChatGptLoginStatus::Authenticated { .. })
                    ),
                    Err(_) => false,
                }
            }
            _ => false,
        }
    }

    /// Signs out at the provider where it can, and deletes the stored tokens.
    pub async fn sign_out(&self, kind: ProviderKind) -> Result<(), String> {
        let account = match kind {
            ProviderKind::ClaudeSubscription => {
                if let Ok(sub) = claude(self.secrets.clone(), self.rt.clone()) {
                    let _ = sub.logout().await;
                }
                CLAUDE_ACCOUNT
            }
            ProviderKind::ChatgptSubscription => {
                if let Ok(sub) = chatgpt(self.secrets.clone(), self.rt.clone()).await {
                    let _ = sub.logout().await;
                }
                CHATGPT_ACCOUNT
            }
            _ => return Ok(()),
        };
        let _guard = STORE.lock().unwrap();
        self.secrets.delete(account)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[derive(Default)]
    struct Memory(Mutex<HashMap<String, String>>);

    impl SecretStore for Memory {
        fn get(&self, account: &str) -> Option<String> {
            self.0.lock().unwrap().get(account).cloned()
        }
        fn set(&self, account: &str, secret: &str) -> Result<(), String> {
            self.0.lock().unwrap().insert(account.into(), secret.into());
            Ok(())
        }
        fn delete(&self, account: &str) -> Result<(), String> {
            self.0.lock().unwrap().remove(account);
            Ok(())
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn the_secret_store_swaps_only_from_the_revision_it_read() {
        let secrets = Arc::new(Memory::default());
        let host = Host::new(secrets.clone(), tokio::runtime::Handle::current());
        assert_eq!(host.load("a"), (0, None));
        assert_eq!(host.swap("a", 0, "one").unwrap(), Ok(1));
        assert_eq!(
            host.swap("a", 0, "stale").unwrap(),
            Err(1),
            "a stale revision conflicts"
        );
        assert_eq!(host.load("a"), (1, Some("one".into())));
        assert_eq!(host.swap("a", 1, "two").unwrap(), Ok(2));
        assert_eq!(host.load("a"), (2, Some("two".into())));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn claude_sign_in_finishes_from_the_loopback_redirect_and_signs_out() {
        let secrets = Arc::new(Memory::default());
        let signin = SignIn::new(secrets.clone(), tokio::runtime::Handle::current());
        let SignInStart::Browser { url, paste } = signin
            .start(ProviderKind::ClaudeSubscription)
            .await
            .unwrap()
        else {
            panic!("Claude signs in in the browser");
        };
        assert!(!paste);
        let url = reqwest::Url::parse(&url).unwrap();
        let q: HashMap<_, _> = url.query_pairs().into_owned().collect();
        let redirect = &q["redirect_uri"];
        assert!(
            redirect.starts_with("http://localhost:") && redirect.ends_with("/callback"),
            "{redirect}"
        );
        assert_eq!(q["code_challenge_method"], "S256");
        // The pending login is in the secret store.
        assert!(secrets.get(CLAUDE_ACCOUNT).unwrap().contains("Pending"));
        // The writer cancels in the browser: the redirect carries an error.
        let waiting = tokio::spawn(async move {
            let r = signin.finish(ProviderKind::ClaudeSubscription, "").await;
            (signin, r)
        });
        tokio::time::sleep(Duration::from_millis(50)).await;
        let page = reqwest::get(format!(
            "{redirect}?error=access_denied&state={}",
            q["state"]
        ))
        .await
        .unwrap();
        let page = page.text().await.unwrap();
        assert!(page.contains(r#"data-state="no""#), "{page}");
        assert!(page.contains("You cancelled the sign-in"));
        let (signin, result) = waiting.await.unwrap();
        assert_eq!(result.unwrap_err(), "Claude sign-in was cancelled.");
        assert!(!signin.signed_in(ProviderKind::ClaudeSubscription).await);
        signin
            .sign_out(ProviderKind::ClaudeSubscription)
            .await
            .unwrap();
        assert!(
            secrets.get(CLAUDE_ACCOUNT).is_none(),
            "sign-out deletes the stored tokens"
        );
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn the_browser_says_connected_only_after_the_sign_in_finishes() {
        let signin = Arc::new(SignIn::new(
            Arc::new(Memory::default()),
            tokio::runtime::Handle::current(),
        ));
        let SignInStart::Browser { url, .. } = signin
            .start(ProviderKind::ClaudeSubscription)
            .await
            .unwrap()
        else {
            panic!("Claude signs in in the browser");
        };
        let url = reqwest::Url::parse(&url).unwrap();
        let q: HashMap<_, _> = url.query_pairs().into_owned().collect();
        let waiting = tokio::spawn({
            let signin = signin.clone();
            async move { signin.finish(ProviderKind::ClaudeSubscription, "").await }
        });
        tokio::time::sleep(Duration::from_millis(50)).await;
        // A redirect without an error that can't be exchanged: its state
        // isn't the one Still sent.
        let page = reqwest::get(format!("{}?code=abc&state=wrong", q["redirect_uri"]))
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        let error = waiting.await.unwrap().unwrap_err();
        assert!(error.starts_with("Sign-in didn't work"), "{error}");
        assert!(page.contains(r#"data-state="no""#), "{page}");
        assert!(page.contains(&error), "the page says why: {page}");
    }

    #[test]
    fn the_page_shows_a_reason_as_text() {
        let page = callback_page("/callback?code=a", Some("bad <b>token</b> & more"));
        assert!(
            page.contains("bad &lt;b&gt;token&lt;/b&gt; &amp; more"),
            "{page}"
        );
        assert!(!page.contains("<b>token"));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_cancelled_wait_gives_up() {
        let signin = Arc::new(SignIn::new(
            Arc::new(Memory::default()),
            tokio::runtime::Handle::current(),
        ));
        signin
            .start(ProviderKind::ClaudeSubscription)
            .await
            .unwrap();
        let waiting = tokio::spawn({
            let signin = signin.clone();
            async move { signin.finish(ProviderKind::ClaudeSubscription, "").await }
        });
        tokio::time::sleep(Duration::from_millis(50)).await;
        signin.cancel();
        assert_eq!(
            waiting.await.unwrap().unwrap_err(),
            "Claude sign-in was cancelled."
        );
    }
}
