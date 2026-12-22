//! The AI commands (ARCHITECTURE.md section 7): the Keychain `SecretStore`,
//! the one `Ai` value, started while `ai.enabled` is on and updated on every
//! settings change, and the `ai_*` commands that forward to it. Events go to
//! every window on the Tauri event `ai`.

use std::path::PathBuf;
use std::sync::{Arc, RwLock};

use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::{AppHandle, Emitter, Listener, Manager, State};
use writer_ai::memory::{MemoryInfo, MemoryStore, NewMemory};
use writer_ai::preferences::{DecisionEntry, NewEntry, Threshold};
use writer_ai::providers::{models, provider_account, search_account};
use writer_ai::{
    Ai, AiDirs, AiSettings, Decision, Dossier, Feedback, ProposalRequest, ProviderKind,
    ProviderSetting, ResearchContext, ReviewRequest, SecretStore,
};

use crate::error::{CmdResult, CommandError};
use crate::state::AppState;

/// Keychain items are filed under the app's bundle id.
const SERVICE: &str = "com.gregthegreek.writer";
/// Where Claude Code keeps its sign-in on this Mac.
const CLAUDE_CODE_ITEM: &str = "Claude Code-credentials";

// The Keychain ------------------------------------------------------------------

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

/// Writer is a Mac app; elsewhere (CI on other systems) nothing is stored.
#[cfg(not(target_os = "macos"))]
impl SecretStore for Keychain {
    fn get(&self, _: &str) -> Option<String> {
        None
    }
    fn set(&self, _: &str, _: &str) -> Result<(), String> {
        Err("The Keychain is only available on macOS.".into())
    }
    fn delete(&self, _: &str) -> Result<(), String> {
        Ok(())
    }
}

/// Whether Claude Code is signed in on this Mac, which the Claude
/// subscription provider uses. Claude Code keeps its sign-in in the
/// Keychain or, when it can't, in `~/.claude/.credentials.json`; Nanocode
/// reads either.
fn claude_code_signed_in() -> bool {
    let dir = std::env::var_os("CLAUDE_CONFIG_DIR")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".claude")));
    if dir.is_some_and(|d| d.join(".credentials.json").is_file()) {
        return true;
    }
    #[cfg(target_os = "macos")]
    {
        use security_framework::item::{ItemClass, ItemSearchOptions, Limit};
        ItemSearchOptions::new()
            .class(ItemClass::generic_password())
            .service(CLAUDE_CODE_ITEM)
            .limit(Limit::Max(1))
            .search()
            .is_ok_and(|found| !found.is_empty())
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

// The Ai value ------------------------------------------------------------------

/// The running `Ai`, with the library folder it was started for.
#[derive(Default)]
pub struct AiState(RwLock<Option<(Ai, PathBuf)>>);

fn ai_settings(state: &AppState) -> AiSettings {
    serde_json::from_value(state.settings.get()["ai"].clone()).unwrap_or_default()
}

/// Starts AI if it's on, and follows every later settings change.
pub fn init(app: &AppHandle) {
    app.manage(AiState::default());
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
    let started = Ai::start(
        AiDirs {
            data: state.data_dir.clone(),
            library: library.clone(),
        },
        settings,
        Arc::new(Keychain),
        Arc::new(move |event| {
            let _ = events.emit("ai", &event);
        }),
        tauri::async_runtime::handle().inner().clone(),
    );
    match started {
        Ok(ai) => *slot = Some((ai, library)),
        Err(e) => eprintln!("Writer: couldn't start AI: {e}"),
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

#[tauri::command]
pub fn ai_submit(slot: State<'_, AiState>, request: ReviewRequest) {
    let _ = with_ai(&slot, |ai| ai.submit(request));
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
/// ("untitled:<label>:<tab id>") to the document's path. Nothing to do while AI is off.
#[tauri::command]
pub fn ai_adopt_feedback(slot: State<'_, AiState>, from: String, to: String) -> CmdResult<()> {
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
pub fn ai_propose(slot: State<'_, AiState>, request: ProposalRequest) -> CmdResult<()> {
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

#[derive(Serialize)]
#[serde(
    tag = "method",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum SignInStart {
    DeviceCode {
        verification_url: String,
        user_code: String,
    },
}

fn info(p: &ProviderSetting) -> ProviderInfo {
    let signed_in = match p.kind {
        ProviderKind::ClaudeSubscription => claude_code_signed_in(),
        _ => p.auth == "none" || Keychain.get(&provider_account(&p.id)).is_some(),
    };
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
    Ok(info(&provider))
}

fn new_provider_id() -> String {
    let ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_micros())
        .unwrap_or_default();
    format!("p{ms:x}")
}

#[tauri::command]
pub fn ai_providers(state: State<'_, AppState>) -> Vec<ProviderInfo> {
    ai_settings(&state).providers.iter().map(info).collect()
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

#[tauri::command]
pub fn ai_remove_provider(app: AppHandle, state: State<'_, AppState>, id: String) -> CmdResult<()> {
    let mut ai = ai_settings(&state);
    ai.providers.retain(|p| p.id != id);
    Keychain.delete(&provider_account(&id)).map_err(invalid)?;
    save_providers(&app, &state, ai)
}

#[tauri::command]
pub async fn ai_test_provider(slot: State<'_, AiState>, id: String) -> CmdResult<TestResult> {
    let test = match with_ai(&slot, |ai| ai.test_provider(&id)) {
        Ok(test) => test,
        Err(e) => {
            return Ok(TestResult {
                ok: false,
                message: e.to_string(),
            })
        }
    };
    Ok(match test.await {
        Ok(message) => TestResult { ok: true, message },
        Err(message) => TestResult { ok: false, message },
    })
}

/// Subscription sign-in. Claude uses Claude Code's sign-in on this Mac;
/// ChatGPT sign-in isn't available yet.
#[tauri::command]
pub fn ai_sign_in_start(kind: ProviderKind) -> CmdResult<SignInStart> {
    match kind {
        ProviderKind::ClaudeSubscription => Ok(SignInStart::DeviceCode {
            verification_url: "https://claude.ai/login".into(),
            user_code: "claude /login".into(),
        }),
        ProviderKind::ChatgptSubscription => Err(invalid(
            "ChatGPT sign-in isn't available in this version. Add an OpenAI API key instead.",
        )),
        _ => Err(invalid("This provider uses an API key, not sign-in.")),
    }
}

#[tauri::command]
pub fn ai_sign_in_finish(
    app: AppHandle,
    state: State<'_, AppState>,
    kind: ProviderKind,
    code: String,
) -> CmdResult<ProviderInfo> {
    let _ = code;
    if kind != ProviderKind::ClaudeSubscription {
        return Err(invalid("ChatGPT sign-in isn't available in this version."));
    }
    if !claude_code_signed_in() {
        return Err(invalid(
            "Writer didn't find a Claude Code sign-in on this Mac. Open Terminal, run `claude`, type /login and sign in, then try again.",
        ));
    }
    add(
        &app,
        &state,
        ProviderSetting {
            id: new_provider_id(),
            kind,
            auth: "subscription".into(),
            label: "Claude (subscription)".into(),
            base_url: None,
        },
    )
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

/// Opens the memory's file in a Writer window, like any document.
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
    slot: State<'_, AiState>,
    question: String,
    context: ResearchContext,
) -> CmdResult<String> {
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
