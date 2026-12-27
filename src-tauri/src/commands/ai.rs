//! The AI commands (ARCHITECTURE.md section 7): the `SecretStore` over a
//! file in Still's data folder, the one `Ai` value, started while `ai.enabled` is on and updated on every
//! settings change, and the `ai_*` commands that forward to it. Sign-in and
//! Test connection work while AI is off. Events go to every window on the
//! Tauri event `ai`.

use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, RwLock};

use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::{AppHandle, Emitter, Listener, Manager, State};
use writer_ai::memory::{MemoryInfo, MemoryStore, NewMemory};
use writer_ai::preferences::{DecisionEntry, NewEntry, Threshold};
use writer_ai::providers::{self, models, provider_account, search_account, Router};
use writer_ai::signin::{SignIn, SignInStart, CHATGPT_ACCOUNT, CLAUDE_ACCOUNT};
use writer_ai::{
    Ai, AiDirs, AiSettings, Decision, Dossier, Feedback, ProposalRequest, ProviderKind,
    ProviderSetting, ResearchContext, ReviewRequest, SecretStore,
};

use crate::error::{CmdResult, CommandError};
use crate::state::AppState;

// Secrets -----------------------------------------------------------------------

/// Keys and sign-in tokens: `secrets.json` in Still's data folder, an
/// object from account to secret that only the writer's user can read.
/// Earlier versions kept them in the Keychain, whose items an ad-hoc signed
/// build can't read after an update without the login password.
pub struct Secrets(PathBuf);

/// Serializes every read-modify-write of the file.
static SECRETS_LOCK: Mutex<()> = Mutex::new(());

impl Secrets {
    pub fn new(state: &AppState) -> Secrets {
        Secrets(state.data_dir.join("secrets.json"))
    }

    fn load(&self) -> Result<BTreeMap<String, String>, String> {
        match fs::read(&self.0) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .map_err(|e| format!("{} is damaged: {e}", self.0.display())),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(BTreeMap::new()),
            Err(e) => Err(format!("Couldn't read {}: {e}", self.0.display())),
        }
    }

    /// Writes the whole file through a temporary file created owner-only.
    fn save(&self, secrets: &BTreeMap<String, String>) -> Result<(), String> {
        let saved = || -> std::io::Result<()> {
            let tmp = self.0.with_extension("json.tmp");
            let mut f = fs::OpenOptions::new()
                .write(true)
                .create(true)
                .truncate(true)
                .mode(0o600)
                .open(&tmp)?;
            // `mode` applies only to a new file.
            f.set_permissions(fs::Permissions::from_mode(0o600))?;
            f.write_all(&serde_json::to_vec_pretty(secrets).unwrap_or_default())?;
            f.sync_all()?;
            fs::rename(&tmp, &self.0)
        };
        saved().map_err(|e| format!("Couldn't save {}: {e}", self.0.display()))
    }

    fn change(&self, edit: impl FnOnce(&mut BTreeMap<String, String>)) -> Result<(), String> {
        let _guard = SECRETS_LOCK.lock().unwrap();
        let mut secrets = self.load()?;
        edit(&mut secrets);
        self.save(&secrets)
    }

    /// Once, when the file doesn't exist yet: copies the keys and sign-ins
    /// that settings name from where earlier versions kept them. Reading
    /// a Keychain item saved by an earlier build asks for the login password
    /// one last time; nothing is read when settings name no secret. The old
    /// items stay where they are, since this build may not delete them.
    fn migrate(&self, ai: &AiSettings, legacy: impl Fn(&str) -> Option<String>) {
        if self.0.exists() {
            return;
        }
        let mut accounts: Vec<String> = ai
            .providers
            .iter()
            .filter_map(|p| match p.kind {
                ProviderKind::ClaudeSubscription => Some(CLAUDE_ACCOUNT.to_string()),
                ProviderKind::ChatgptSubscription => Some(CHATGPT_ACCOUNT.to_string()),
                _ if p.auth == "api_key" => Some(provider_account(&p.id)),
                _ => None,
            })
            .collect();
        if ai.research.web_search_key {
            accounts.push(search_account(&ai.research.web_search));
        }
        let found = accounts
            .into_iter()
            .filter_map(|account| legacy(&account).map(|secret| (account, secret)))
            .collect();
        if let Err(e) = self.save(&found) {
            eprintln!("Still: couldn't move keys out of the Keychain: {e}");
        }
    }
}

impl SecretStore for Secrets {
    fn get(&self, account: &str) -> Option<String> {
        let _guard = SECRETS_LOCK.lock().unwrap();
        self.load().ok()?.remove(account)
    }

    fn set(&self, account: &str, secret: &str) -> Result<(), String> {
        self.change(|s| {
            s.insert(account.to_string(), secret.to_string());
        })
    }

    fn delete(&self, account: &str) -> Result<(), String> {
        if !self.0.exists() {
            return Ok(());
        }
        self.change(|s| {
            s.remove(account);
        })
    }
}

/// Keychain and keyring items from earlier versions are filed under the
/// app's bundle id.
const SERVICE: &str = "com.gregthegreek.still";

/// A secret an earlier version saved in the Keychain.
#[cfg(target_os = "macos")]
fn legacy_secret(account: &str) -> Option<String> {
    let bytes = security_framework::passwords::get_generic_password(SERVICE, account).ok()?;
    String::from_utf8(bytes).ok()
}

/// A secret an earlier version saved in the desktop's keyring through the
/// freedesktop.org Secret Service; unlocking it may show the keyring's prompt.
#[cfg(target_os = "linux")]
fn legacy_secret(account: &str) -> Option<String> {
    use dbus_secret_service::{EncryptionType, SecretService};
    use std::collections::HashMap;

    let ss = SecretService::connect(EncryptionType::Plain).ok()?;
    let found = ss
        .search_items(HashMap::from([("service", SERVICE), ("account", account)]))
        .ok()?;
    let item = found.unlocked.into_iter().chain(found.locked).next()?;
    item.unlock().ok()?;
    String::from_utf8(item.get_secret().ok()?).ok()
}

// The Ai value ------------------------------------------------------------------

/// The running `Ai`, with the library folder it was started for.
#[derive(Default)]
pub struct AiState(RwLock<Option<(Ai, PathBuf)>>);

pub(crate) fn ai_settings(state: &AppState) -> AiSettings {
    serde_json::from_value(state.settings.get()["ai"].clone()).unwrap_or_default()
}

/// Subscription sign-in, which works while AI is off.
pub struct SignInState(SignIn);

/// The one model router: the running `Ai` uses it, and Test connection
/// uses it while AI is off, so Nanocode runs on one thread either way.
pub struct Models(pub(crate) Arc<Router>);

/// Starts AI if it's on, and follows every later settings change.
pub fn init(app: &AppHandle) {
    app.manage(AiState::default());
    let state = app.state::<AppState>();
    Secrets::new(&state).migrate(&ai_settings(&state), legacy_secret);
    let dirs = AiDirs {
        data: state.data_dir.clone(),
        library: state.library(),
    };
    app.manage(Models(Arc::new(Router::new(
        &dirs,
        Arc::new(Secrets::new(&state)),
        tauri::async_runtime::handle().inner().clone(),
    ))));
    app.manage(SignInState(SignIn::new(
        Arc::new(Secrets::new(&state)),
        tauri::async_runtime::handle().inner().clone(),
    )));
    apply(app);
    let handle = app.clone();
    app.listen_any("settings-changed", move |_| apply(&handle));
}

/// Brings the running `Ai` in line with settings: started, updated,
/// restarted for a new library folder, or shut down.
fn apply(app: &AppHandle) {
    let state = app.state::<AppState>();
    let settings = ai_settings(&state);
    let library = state.library();
    let slot = app.state::<AiState>();
    let mut slot = slot.0.write().unwrap();
    if let Some((ai, folder)) = slot.as_ref() {
        if settings.enabled && *folder == library {
            if ai.settings() != settings {
                ai.update_settings(settings);
            }
            return;
        }
        if let Some((ai, _)) = slot.take() {
            ai.shutdown();
        }
    }
    if !settings.enabled {
        return;
    }
    let events = app.clone();
    let started = Ai::with_model(
        AiDirs {
            data: state.data_dir.clone(),
            library: library.clone(),
        },
        settings,
        Arc::new(Secrets::new(&state)),
        app.state::<Models>().0.clone(),
        Arc::new(move |event| {
            let _ = events.emit("ai", &event);
        }),
        tauri::async_runtime::handle().inner().clone(),
    );
    match started {
        Ok(ai) => *slot = Some((ai, library)),
        Err(e) => eprintln!("Still: couldn't start AI: {e}"),
    }
}

fn invalid(e: impl std::fmt::Display) -> CommandError {
    CommandError::Invalid(e.to_string())
}

/// Runs `f` on the running `Ai`, or answers that AI is off.
fn with_ai<T>(slot: &AiState, f: impl FnOnce(&Ai) -> T) -> CmdResult<T> {
    match slot.0.read().unwrap().as_ref() {
        Some((ai, _)) => Ok(f(ai)),
        None => Err(invalid("Turn on AI in Settings › AI first.")),
    }
}

fn memory_store(state: &AppState) -> MemoryStore {
    MemoryStore::new(state.data_dir.join("memory"), state.library())
}

// Review --------------------------------------------------------------------------

/// Refuses AI work for a page the writer turned AI off for, so nothing from
/// it reaches a provider whatever the window asks.
fn page_on(state: &AppState, doc: &str) -> CmdResult<()> {
    if state.ai_off.is_on(doc) {
        Ok(())
    } else {
        Err(invalid("AI is off for this page."))
    }
}

/// Whether AI is on for one page: true unless the writer turned it off there.
#[tauri::command]
pub fn ai_page(state: State<'_, AppState>, doc: String) -> bool {
    state.ai_off.is_on(&doc)
}

#[derive(Clone, Serialize)]
pub struct PageAi {
    doc: String,
    on: bool,
}

/// Turns AI on or off for one page. Turning it off drops the page's queued
/// and running reviews; every window showing the page hears `ai-page`.
#[tauri::command]
pub fn ai_set_page(
    app: AppHandle,
    state: State<'_, AppState>,
    slot: State<'_, AiState>,
    doc: String,
    on: bool,
) -> CmdResult<()> {
    state.ai_off.set(&doc, on)?;
    if !on {
        let _ = with_ai(&slot, |ai| ai.cancel_document(&doc));
    }
    let _ = app.emit("ai-page", PageAi { doc, on });
    Ok(())
}

#[tauri::command]
pub fn ai_submit(state: State<'_, AppState>, slot: State<'_, AiState>, request: ReviewRequest) {
    if page_on(&state, &request.doc).is_ok() {
        let _ = with_ai(&slot, |ai| ai.submit(request));
    }
}

#[tauri::command]
pub fn ai_cancel(slot: State<'_, AiState>, doc: String) {
    let _ = with_ai(&slot, |ai| ai.cancel_document(&doc));
}

#[tauri::command]
pub fn ai_feedback(slot: State<'_, AiState>, doc: String) -> Vec<Feedback> {
    with_ai(&slot, |ai| ai.feedback(&doc)).unwrap_or_default()
}

/// An untitled window's first save: its feedback moves from `from`
/// ("untitled:<label>:<tab id>") to the document's path, and so does the
/// page's AI setting. Feedback has nothing to move while AI is off.
#[tauri::command]
pub fn ai_adopt_feedback(
    state: State<'_, AppState>,
    slot: State<'_, AiState>,
    from: String,
    to: String,
) -> CmdResult<()> {
    state.ai_off.moved(&from, &to)?;
    match with_ai(&slot, |ai| ai.adopt_feedback(&from, &to)) {
        Ok(result) => result.map_err(invalid),
        Err(_) => Ok(()),
    }
}

#[tauri::command]
pub fn ai_decide(
    slot: State<'_, AiState>,
    doc: String,
    id: String,
    decision: Decision,
) -> CmdResult<()> {
    with_ai(&slot, |ai| ai.decide(&doc, &id, decision))?.map_err(invalid)
}

#[tauri::command]
pub fn ai_propose(
    state: State<'_, AppState>,
    slot: State<'_, AiState>,
    request: ProposalRequest,
) -> CmdResult<()> {
    page_on(&state, &request.doc)?;
    with_ai(&slot, |ai| ai.propose(request))
}

#[tauri::command]
pub fn ai_record(slot: State<'_, AiState>, doc: String, entries: Vec<NewEntry>) -> CmdResult<()> {
    with_ai(&slot, |ai| ai.record(&doc, entries))?.map_err(invalid)
}

#[tauri::command]
pub fn ai_decisions(slot: State<'_, AiState>) -> Vec<DecisionEntry> {
    with_ai(&slot, |ai| ai.decisions()).unwrap_or_default()
}

#[tauri::command]
pub fn ai_thresholds(slot: State<'_, AiState>) -> Vec<Threshold> {
    with_ai(&slot, |ai| ai.thresholds()).unwrap_or_default()
}

#[tauri::command]
pub fn ai_reset_threshold(
    slot: State<'_, AiState>,
    reviewer: String,
    kind: String,
) -> CmdResult<()> {
    with_ai(&slot, |ai| ai.reset_threshold(&reviewer, &kind))?.map_err(invalid)
}

// Providers -------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderInfo {
    id: String,
    kind: ProviderKind,
    label: String,
    base_url: Option<String>,
    signed_in: bool,
    models: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewProvider {
    kind: ProviderKind,
    label: String,
    base_url: Option<String>,
    api_key: Option<String>,
}

#[derive(Serialize)]
pub struct TestResult {
    ok: bool,
    message: String,
}

fn subscription(kind: ProviderKind) -> bool {
    matches!(
        kind,
        ProviderKind::ClaudeSubscription | ProviderKind::ChatgptSubscription
    )
}

/// A provider as Settings shows it; `signed_in` comes from the caller for
/// subscriptions, whose state needs an async check.
fn info(state: &AppState, p: &ProviderSetting, signed_in: Option<bool>) -> ProviderInfo {
    let signed_in = signed_in.unwrap_or_else(|| {
        p.auth == "none" || Secrets::new(state).get(&provider_account(&p.id)).is_some()
    });
    ProviderInfo {
        id: p.id.clone(),
        kind: p.kind,
        label: p.label.clone(),
        base_url: p.base_url.clone(),
        signed_in,
        models: models(p.kind),
    }
}

/// Saves the providers list (and default models when there were none) and
/// tells every window, which also updates the running `Ai`.
fn save_providers(app: &AppHandle, state: &AppState, mut ai: AiSettings) -> CmdResult<()> {
    if let Some(first) = ai.providers.first() {
        for model in [&mut ai.ambient_model, &mut ai.on_demand_model] {
            let gone = !ai.providers.iter().any(|p| p.id == model.provider);
            if gone {
                model.provider = first.id.clone();
                model.model = models(first.kind).into_iter().next().unwrap_or_default();
            }
        }
    }
    let patch = json!({ "ai": {
        "providers": ai.providers,
        "ambientModel": ai.ambient_model,
        "onDemandModel": ai.on_demand_model,
    }});
    let settings = state.settings.apply(&patch)?;
    let _ = app.emit("settings-changed", &settings);
    Ok(())
}

fn add(app: &AppHandle, state: &AppState, provider: ProviderSetting) -> CmdResult<ProviderInfo> {
    let mut ai = ai_settings(state);
    ai.providers.push(provider.clone());
    save_providers(app, state, ai)?;
    Ok(info(
        state,
        &provider,
        subscription(provider.kind).then_some(true),
    ))
}

fn new_provider_id() -> String {
    let ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_micros())
        .unwrap_or_default();
    format!("p{ms:x}")
}

#[tauri::command]
pub async fn ai_providers(app: AppHandle) -> Vec<ProviderInfo> {
    let state = app.state::<AppState>();
    let providers = ai_settings(&state).providers;
    let signin = app.state::<SignInState>();
    let mut out = Vec::new();
    for p in &providers {
        let signed_in = if subscription(p.kind) {
            Some(signin.0.signed_in(p.kind).await)
        } else {
            None
        };
        out.push(info(&state, p, signed_in));
    }
    out
}

#[tauri::command]
pub fn ai_add_provider(
    app: AppHandle,
    state: State<'_, AppState>,
    provider: NewProvider,
) -> CmdResult<ProviderInfo> {
    let key = provider
        .api_key
        .map(|k| k.trim().to_string())
        .filter(|k| !k.is_empty());
    let base_url = provider
        .base_url
        .map(|u| u.trim().to_string())
        .filter(|u| !u.is_empty());
    match provider.kind {
        ProviderKind::Anthropic | ProviderKind::Openai if key.is_none() => {
            return Err(invalid("Paste an API key."))
        }
        ProviderKind::OpenaiCompatible | ProviderKind::ChatCompletions if base_url.is_none() => {
            return Err(invalid("Enter the server's address."))
        }
        ProviderKind::ChatgptSubscription | ProviderKind::ClaudeSubscription => {
            return Err(invalid("Add a subscription with Sign in."))
        }
        _ => {}
    }
    let id = new_provider_id();
    if let Some(key) = &key {
        Secrets::new(&state)
            .set(&provider_account(&id), key)
            .map_err(invalid)?;
    }
    let label = provider.label.trim().to_string();
    add(
        &app,
        &state,
        ProviderSetting {
            id,
            kind: provider.kind,
            auth: if key.is_some() { "api_key" } else { "none" }.into(),
            label,
            base_url,
        },
    )
}

/// Removes a provider and its key; for a subscription this is Sign out,
/// which also deletes Still's sign-in.
#[tauri::command]
pub async fn ai_remove_provider(app: AppHandle, id: String) -> CmdResult<()> {
    let state = app.state::<AppState>();
    let mut ai = ai_settings(&state);
    if let Some(p) = ai.providers.iter().find(|p| p.id == id) {
        if subscription(p.kind) {
            app.state::<SignInState>()
                .0
                .sign_out(p.kind)
                .await
                .map_err(invalid)?;
        }
    }
    ai.providers.retain(|p| p.id != id);
    Secrets::new(&state)
        .delete(&provider_account(&id))
        .map_err(invalid)?;
    save_providers(&app, &state, ai)
}

/// Test connection, whether or not AI is on.
#[tauri::command]
pub async fn ai_test_provider(
    state: State<'_, AppState>,
    models: State<'_, Models>,
    id: String,
) -> CmdResult<TestResult> {
    Ok(
        match providers::test(models.0.as_ref(), &ai_settings(&state), &id).await {
            Ok(message) => TestResult { ok: true, message },
            Err(message) => TestResult { ok: false, message },
        },
    )
}

fn open_in_browser(url: &str) {
    let _ = super::links::system_open().arg(url).status();
}

/// Starts a subscription sign-in in Still and opens the browser: Claude's
/// sign-in page, or ChatGPT's page for entering the code shown in Settings.
#[tauri::command]
pub async fn ai_sign_in_start(app: AppHandle, kind: ProviderKind) -> CmdResult<SignInStart> {
    let start = app
        .state::<SignInState>()
        .0
        .start(kind)
        .await
        .map_err(invalid)?;
    match &start {
        SignInStart::Browser { url, .. } => open_in_browser(url),
        SignInStart::DeviceCode {
            verification_url, ..
        } => open_in_browser(verification_url),
    }
    Ok(start)
}

/// Finishes it, with a pasted code or by waiting for the browser for up to
/// fifteen minutes, and adds the provider unless it's there already.
#[tauri::command]
pub async fn ai_sign_in_finish(
    app: AppHandle,
    kind: ProviderKind,
    code: String,
) -> CmdResult<ProviderInfo> {
    app.state::<SignInState>()
        .0
        .finish(kind, &code)
        .await
        .map_err(invalid)?;
    let state = app.state::<AppState>();
    if let Some(p) = ai_settings(&state)
        .providers
        .iter()
        .find(|p| p.kind == kind)
    {
        return Ok(info(&state, p, Some(true)));
    }
    let label = if kind == ProviderKind::ClaudeSubscription {
        "Claude (subscription)"
    } else {
        "ChatGPT (subscription)"
    };
    add(
        &app,
        &state,
        ProviderSetting {
            id: new_provider_id(),
            kind,
            auth: "subscription".into(),
            label: label.into(),
            base_url: None,
        },
    )
}

#[tauri::command]
pub fn ai_sign_in_cancel(signin: State<'_, SignInState>) {
    signin.0.cancel();
}

#[tauri::command]
pub fn ai_set_search_key(
    state: State<'_, AppState>,
    service: String,
    key: Option<String>,
) -> CmdResult<()> {
    let account = search_account(&service);
    let secrets = Secrets::new(&state);
    match key.map(|k| k.trim().to_string()).filter(|k| !k.is_empty()) {
        Some(key) => secrets.set(&account, &key),
        None => secrets.delete(&account),
    }
    .map_err(invalid)
}

// Memory --------------------------------------------------------------------------------

#[tauri::command]
pub fn ai_memory_list(state: State<'_, AppState>) -> Vec<MemoryInfo> {
    memory_store(&state).list()
}

/// Opens the memory's file in a Still window, like any document.
#[tauri::command]
pub fn ai_memory_open(app: AppHandle, state: State<'_, AppState>, id: String) -> CmdResult<()> {
    let path = memory_store(&state).path(&id).map_err(invalid)?;
    crate::windows::open_document_window(&app, &path)
}

#[tauri::command]
pub fn ai_memory_delete(state: State<'_, AppState>, id: String) -> CmdResult<()> {
    memory_store(&state).delete(&id).map_err(invalid)
}

#[tauri::command]
pub fn ai_memory_add(state: State<'_, AppState>, memory: NewMemory) -> CmdResult<MemoryInfo> {
    memory_store(&state).add(memory).map_err(invalid)
}

// Research ----------------------------------------------------------------------------

#[tauri::command]
pub fn ai_research_start(
    state: State<'_, AppState>,
    slot: State<'_, AiState>,
    doc: String,
    question: String,
    context: ResearchContext,
) -> CmdResult<String> {
    // The question and context come from the page it was asked on.
    page_on(&state, &doc)?;
    with_ai(&slot, |ai| ai.research_start(question, context))?.map_err(invalid)
}

#[tauri::command]
pub fn ai_research_cancel(slot: State<'_, AiState>, id: String) {
    let _ = with_ai(&slot, |ai| ai.research_cancel(&id));
}

#[tauri::command]
pub fn ai_research_list(slot: State<'_, AiState>) -> Vec<Dossier> {
    with_ai(&slot, |ai| ai.research_list()).unwrap_or_default()
}

#[tauri::command]
pub fn ai_research_get(slot: State<'_, AiState>, id: String) -> CmdResult<Dossier> {
    with_ai(&slot, |ai| ai.research_get(&id))?
        .ok_or_else(|| CommandError::NotFound("That research is gone.".into()))
}

/// Writes a dossier into the library as Markdown; returns the new file's path.
#[tauri::command]
pub fn ai_research_save(
    slot: State<'_, AiState>,
    state: State<'_, AppState>,
    id: String,
    folder: String,
) -> CmdResult<String> {
    let dossier = with_ai(&slot, |ai| ai.research_get(&id))?
        .ok_or_else(|| CommandError::NotFound("That research is gone.".into()))?;
    let folder = state.inside(&folder)?;
    let stem = crate::files::name_from_first_line(&dossier.question);
    let path = crate::files::free_path(&folder, &stem, "md", None);
    crate::files::write_atomic(&path, dossier.markdown().as_bytes())?;
    Ok(path.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;

    use super::*;

    #[test]
    fn keys_move_out_of_the_keychain_once_into_an_owner_only_file() {
        let dir = std::env::temp_dir().join(format!("still-secrets-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let secrets = Secrets(dir.join("secrets.json"));
        let ai: AiSettings = serde_json::from_value(json!({
            "providers": [
                { "id": "p1", "kind": "anthropic", "auth": "api_key" },
                { "id": "p2", "kind": "claude_subscription", "auth": "subscription" },
                { "id": "p3", "kind": "openai_compatible", "auth": "none", "baseUrl": "http://localhost:11434" },
            ],
            "research": { "webSearch": "brave", "webSearchKey": true },
        }))
        .unwrap();

        // Only the accounts settings name are read, so a writer without
        // keys never sees the Keychain prompt.
        let asked = RefCell::new(Vec::new());
        secrets.migrate(&ai, |account| {
            asked.borrow_mut().push(account.to_string());
            (account != "search:brave").then(|| format!("old {account}"))
        });
        assert_eq!(
            *asked.borrow(),
            ["provider:p1", "subscription:claude", "search:brave"]
        );
        assert_eq!(
            secrets.get("provider:p1").as_deref(),
            Some("old provider:p1")
        );
        assert_eq!(
            secrets.get("subscription:claude").as_deref(),
            Some("old subscription:claude")
        );
        assert_eq!(secrets.get("search:brave"), None);
        let mode = fs::metadata(&secrets.0).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);

        // The next launch reads nothing old, and later changes keep the rest.
        secrets.migrate(&ai, |_| panic!("read the Keychain again"));
        secrets.set("search:brave", "new").unwrap();
        secrets.delete("provider:p1").unwrap();
        assert_eq!(secrets.get("search:brave").as_deref(), Some("new"));
        assert_eq!(secrets.get("provider:p1"), None);
        assert!(secrets.get("subscription:claude").is_some());
        let _ = fs::remove_dir_all(&dir);
    }
}
