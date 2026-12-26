//! The AI commands (ARCHITECTURE.md section 7): the `SecretStore` over the
//! Keychain, or the desktop keyring on Linux,
//! the one `Ai` value, started while `ai.enabled` is on and updated on every
//! settings change, and the `ai_*` commands that forward to it. Sign-in and
//! Test connection work while AI is off. Events go to every window on the
//! Tauri event `ai`.

use std::path::PathBuf;
use std::sync::{Arc, RwLock};

use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::{AppHandle, Emitter, Listener, Manager, State};
use writer_ai::memory::{MemoryInfo, MemoryStore, NewMemory};
use writer_ai::preferences::{DecisionEntry, NewEntry, Threshold};
use writer_ai::providers::{self, models, provider_account, search_account, Router};
use writer_ai::signin::{SignIn, SignInStart};
use writer_ai::{
    Ai, AiDirs, AiSettings, Decision, Dossier, Feedback, ProposalRequest, ProviderKind,
    ProviderSetting, ResearchContext, ReviewRequest, SecretStore,
};

use crate::error::{CmdResult, CommandError};
use crate::state::AppState;

/// Keychain and keyring items are filed under the app's bundle id.
const SERVICE: &str = "com.gregthegreek.still";

// The Keychain ------------------------------------------------------------------

/// The system's secret store: the Keychain on the Mac, the Secret Service on Linux.
pub struct Keychain;

#[cfg(target_os = "macos")]
impl SecretStore for Keychain {
    fn get(&self, account: &str) -> Option<String> {
        let bytes = security_framework::passwords::get_generic_password(SERVICE, account).ok()?;
        String::from_utf8(bytes).ok()
    }

    fn set(&self, account: &str, secret: &str) -> Result<(), String> {
        security_framework::passwords::set_generic_password(SERVICE, account, secret.as_bytes())
            .map_err(|e| format!("Couldn't save to the Keychain: {e}"))
    }

    fn delete(&self, account: &str) -> Result<(), String> {
        match security_framework::passwords::delete_generic_password(SERVICE, account) {
            Ok(()) => Ok(()),
            // Nothing to delete is fine.
            Err(e) if e.code() == -25300 => Ok(()),
            Err(e) => Err(format!("Couldn't remove it from the Keychain: {e}")),
        }
    }
}

/// On Linux, the desktop's keyring through the freedesktop.org Secret
/// Service: GNOME Keyring, KWallet or KeePassXC. Items carry the same
/// service and account as Keychain items, so `secret-tool` finds them.
#[cfg(target_os = "linux")]
mod keyring {
    use std::collections::HashMap;

    use dbus_secret_service::{EncryptionType, Error, Item, SecretService};

    use super::SERVICE;

    const MISSING: &str =
        "Still keeps keys in the desktop's keyring, and none is running. Install GNOME Keyring or KWallet";

    fn connect() -> Result<SecretService, String> {
        // The secret travels over the writer's own session bus, unencrypted
        // there as with `secret-tool`; the keyring encrypts it at rest.
        SecretService::connect(EncryptionType::Plain).map_err(|e| match e {
            Error::Unavailable => MISSING.to_string(),
            e => e.to_string(),
        })
    }

    fn attributes(account: &str) -> HashMap<&str, &str> {
        HashMap::from([("service", SERVICE), ("account", account)])
    }

    /// The account's items, unlocked; unlocking may show the keyring's prompt.
    fn items<'a>(ss: &'a SecretService, account: &str) -> Result<Vec<Item<'a>>, Error> {
        let found = ss.search_items(attributes(account))?;
        for item in &found.locked {
            item.unlock()?;
        }
        Ok(found.unlocked.into_iter().chain(found.locked).collect())
    }

    pub fn get(account: &str) -> Option<String> {
        let ss = connect().ok()?;
        let secret = items(&ss, account).ok()?.first()?.get_secret().ok()?;
        String::from_utf8(secret).ok()
    }

    pub fn set(account: &str, secret: &str) -> Result<(), String> {
        let saved = || -> Result<(), String> {
            let ss = connect()?;
            let collection = ss.get_any_collection().map_err(|e| e.to_string())?;
            collection.ensure_unlocked().map_err(|e| e.to_string())?;
            collection
                .create_item(
                    &format!("Still: {account}"),
                    attributes(account),
                    secret.as_bytes(),
                    true,
                    "text/plain",
                )
                .map_err(|e| e.to_string())?;
            Ok(())
        };
        saved().map_err(|e| format!("Couldn't save to the keyring: {e}"))
    }

    pub fn delete(account: &str) -> Result<(), String> {
        let removed = || -> Result<(), String> {
            let ss = match SecretService::connect(EncryptionType::Plain) {
                // Without a keyring nothing was saved.
                Err(Error::Unavailable) => return Ok(()),
                connected => connected.map_err(|e| e.to_string())?,
            };
            for item in items(&ss, account).map_err(|e| e.to_string())? {
                item.delete().map_err(|e| e.to_string())?;
            }
            Ok(())
        };
        removed().map_err(|e| format!("Couldn't remove it from the keyring: {e}"))
    }
}

#[cfg(target_os = "linux")]
impl SecretStore for Keychain {
    fn get(&self, account: &str) -> Option<String> {
        keyring::get(account)
    }
    fn set(&self, account: &str, secret: &str) -> Result<(), String> {
        keyring::set(account, secret)
    }
    fn delete(&self, account: &str) -> Result<(), String> {
        keyring::delete(account)
    }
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
    let dirs = AiDirs {
        data: state.data_dir.clone(),
        library: state.library(),
    };
    app.manage(Models(Arc::new(Router::new(
        &dirs,
        Arc::new(Keychain),
        tauri::async_runtime::handle().inner().clone(),
    ))));
    app.manage(SignInState(SignIn::new(
        Arc::new(Keychain),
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
        Arc::new(Keychain),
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
fn info(p: &ProviderSetting, signed_in: Option<bool>) -> ProviderInfo {
    let signed_in = signed_in
        .unwrap_or_else(|| p.auth == "none" || Keychain.get(&provider_account(&p.id)).is_some());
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
    Ok(info(&provider, subscription(provider.kind).then_some(true)))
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
    let providers = ai_settings(&app.state::<AppState>()).providers;
    let signin = app.state::<SignInState>();
    let mut out = Vec::new();
    for p in &providers {
        let signed_in = if subscription(p.kind) {
            Some(signin.0.signed_in(p.kind).await)
        } else {
            None
        };
        out.push(info(p, signed_in));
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
        Keychain.set(&provider_account(&id), key).map_err(invalid)?;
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
/// which also deletes Still's sign-in from the Keychain.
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
    Keychain.delete(&provider_account(&id)).map_err(invalid)?;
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
        return Ok(info(p, Some(true)));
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
pub fn ai_set_search_key(service: String, key: Option<String>) -> CmdResult<()> {
    let account = search_account(&service);
    match key.map(|k| k.trim().to_string()).filter(|k| !k.is_empty()) {
        Some(key) => Keychain.set(&account, &key),
        None => Keychain.delete(&account),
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
