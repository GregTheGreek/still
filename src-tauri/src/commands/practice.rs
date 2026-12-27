//! Practice commands (ARCHITECTURE.md section 20): the active plan, starting
//! and finishing sessions, importing and exporting finished plans, and
//! the two kinds of request Practice makes to the writer's provider: Adapt,
//! and feedback on a draft (a review or a comparison).

use std::fs;
use std::path::Path;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;
use writer_ai::providers::{self, CancelToken, ReviewModel, ReviewTurn};

use crate::error::{CmdResult, CommandError};
use crate::files;
use crate::practice::{Pinned, Plan, Practice, Review, Session, MAX_BYTES, MAX_EXCERPT_BYTES};
use crate::state::AppState;

const ADAPT_INSTRUCTIONS: &str = include_str!("../practice-adapt.md");
const REVIEW_INSTRUCTIONS: &str = include_str!("../practice-review.md");
const COMPARE_INSTRUCTIONS: &str = include_str!("../practice-compare.md");

/// Tells every window the active practice changed.
pub fn changed(app: &AppHandle, practice: &Option<Practice>) {
    let _ = app.emit("practice-changed", practice);
}

/// The active practice. A draft whose file is gone, such as one sent to
/// the Trash, is forgotten here, so Start makes a new one.
#[tauri::command]
pub fn practice_get(app: AppHandle, state: State<'_, AppState>) -> CmdResult<Option<Practice>> {
    if state.practice.forget_missing()? {
        changed(&app, &state.practice.get());
    }
    Ok(state.practice.get())
}

/// Practice's drafts follow a move or rename through Still, and a draft
/// trashed alone or with its folder is forgotten; open Practice panels hear
/// of either.
pub fn moved(app: &AppHandle, state: &AppState, from: &Path, to: Option<&Path>) {
    let result = match to {
        Some(to) => state
            .practice
            .moved(&from.to_string_lossy(), &to.to_string_lossy())
            .map_err(CommandError::from),
        None => state.practice.forget_missing(),
    };
    match result {
        Ok(true) => changed(app, &state.practice.get()),
        Ok(false) => {}
        Err(e) => eprintln!("Still: couldn't update practice drafts: {e}"),
    }
}

/// Makes `plan` the active plan, or removes the active plan with `None`.
/// The window asks the writer before replacing one. Drafts stay.
#[tauri::command]
pub fn practice_set_plan(
    app: AppHandle,
    state: State<'_, AppState>,
    plan: Option<Plan>,
) -> CmdResult<Option<Practice>> {
    let next = state.practice.set_plan(plan)?;
    changed(&app, &next);
    Ok(next)
}

/// The draft for session `number`, created empty in
/// `Practice/<plan title>/` on first start. Still picks the name.
#[tauri::command]
pub fn practice_start(
    app: AppHandle,
    state: State<'_, AppState>,
    number: usize,
) -> CmdResult<String> {
    let library = state.library().canonicalize()?;
    let (path, next) = state.practice.start(&library, number)?;
    changed(&app, &next);
    Ok(path)
}

/// Marks session `number` complete, or not complete again.
#[tauri::command]
pub fn practice_complete(
    app: AppHandle,
    state: State<'_, AppState>,
    number: usize,
    done: bool,
) -> CmdResult<Option<Practice>> {
    let next = state.practice.update(|slot| {
        let p = slot
            .as_mut()
            .ok_or_else(|| CommandError::Invalid("There's no active plan.".into()))?;
        if number < 1 || number > p.plan.sessions.len() {
            return Err(CommandError::Invalid(
                "That session isn't in the plan.".into(),
            ));
        }
        if done {
            p.completed.insert(number);
        } else {
            p.completed.remove(&number);
        }
        Ok(())
    })?;
    changed(&app, &next);
    Ok(next)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedCourse {
    /// Where the course came from; Adapt checks it against pages with AI off.
    path: String,
    name: String,
    text: String,
    /// The file is a library page with AI turned off, so Adapt won't send it.
    ai_off: bool,
}

fn source_key(path: &Path) -> String {
    path.canonicalize()
        .unwrap_or_else(|_| path.to_path_buf())
        .to_string_lossy()
        .into_owned()
}

/// Shows an Open panel for a course and reads the file the writer picks.
#[tauri::command]
pub async fn practice_choose_course(app: AppHandle) -> CmdResult<Option<ImportedCourse>> {
    let handle = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        handle
            .dialog()
            .file()
            .set_title("Import a course")
            .add_filter("Markdown", &["md", "markdown", "txt"])
            .blocking_pick_file()
    })
    .await
    .map_err(|e| CommandError::Io(e.to_string()))?;
    let Some(path) = picked.and_then(|p| p.into_path().ok()) else {
        return Ok(None);
    };
    if fs::metadata(&path)?.len() > MAX_BYTES as u64 {
        return Err(CommandError::Invalid(
            "The file is larger than 64 KB. Practice imports smaller courses.".into(),
        ));
    }
    let text = String::from_utf8(fs::read(&path)?)
        .map_err(|_| CommandError::Invalid("The file isn't UTF-8 text.".into()))?;
    let state = app.state::<AppState>();
    let key = source_key(&path);
    Ok(Some(ImportedCourse {
        path: key.clone(),
        name: path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default(),
        text,
        ai_off: !state.ai_off.is_on(&key),
    }))
}

/// Shows a Save panel titled `title` and writes a finished plan the window
/// built: the active plan alone, without drafts or progress, or the template.
#[tauri::command]
pub async fn practice_export(
    app: AppHandle,
    title: String,
    name: String,
    text: String,
) -> CmdResult<bool> {
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title(title)
            .set_file_name(format!("{}.md", files::name_from_first_line(&name)))
            .add_filter("Markdown", &["md"])
            .blocking_save_file()
    })
    .await
    .map_err(|e| CommandError::Io(e.to_string()))?;
    let Some(path) = picked.and_then(|p| p.into_path().ok()) else {
        return Ok(false);
    };
    files::write_atomic(&path, text.as_bytes())?;
    Ok(true)
}

/// Adapt: sends the course text and the writer's preferences, and nothing
/// else, to the on-demand model in one request with no tools, and returns
/// its answer for the window to validate. Refused while AI is off, and for
/// a course read from a page with AI off (`source` is the imported file;
/// none for the bundled course).
#[tauri::command]
pub async fn practice_adapt(
    state: State<'_, AppState>,
    models: State<'_, super::ai::Models>,
    course: String,
    preferences: String,
    source: Option<String>,
) -> CmdResult<String> {
    let settings = super::ai::ai_settings(&state);
    if !settings.enabled {
        return Err(CommandError::Invalid(
            "Turn on AI in Settings › AI to adapt a course.".into(),
        ));
    }
    if source.is_some_and(|s| !state.ai_off.is_on(&source_key(Path::new(&s)))) {
        return Err(CommandError::Invalid(
            "AI is off for the page this course came from.".into(),
        ));
    }
    if course.len() + preferences.len() > MAX_BYTES {
        return Err(CommandError::Invalid(
            "The course is larger than 64 KB.".into(),
        ));
    }
    let provider = providers::resolve(&settings, &settings.on_demand_model)
        .map_err(|e| CommandError::Invalid(e.to_string()))?;
    let prefs = preferences.trim();
    let prompt = format!(
        "<course>\n{}\n</course>\n\n<preferences>\n{}\n</preferences>",
        course.trim(),
        if prefs.is_empty() { "(none)" } else { prefs }
    );
    let turn = ReviewTurn {
        provider,
        model: settings.on_demand_model.model.clone(),
        instructions: ADAPT_INSTRUCTIONS.into(),
        prompt,
        tools: vec![],
        timeout_secs: 180,
    };
    let out = models
        .0
        .review(turn, CancelToken::new())
        .await
        .map_err(|e| CommandError::Invalid(e.to_string()))?;
    Ok(out.final_message)
}

/// Exactly what a review or comparison sends, for the window to show before
/// the writer sends it: where it goes, Still's instructions and the prompt.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedbackRequest {
    provider: String,
    model: String,
    instructions: String,
    prompt: String,
}

/// The prompt for one review or comparison: the session's exercise, focus
/// and question, and the text the writer chose. A comparison also holds the
/// excerpt the session's last review was about. Nothing else: no other
/// session, draft, memory or writing history.
pub fn feedback_prompt(session: &Session, text: &str, previous: Option<&str>) -> String {
    let mut parts = vec![format!(
        "<exercise>\n{}\n</exercise>",
        session.exercise.trim()
    )];
    if let Some(focus) = &session.focus {
        parts.push(format!("<focus>\n{}\n</focus>", focus.trim()));
    }
    parts.push(format!(
        "<question>\n{}\n</question>",
        session.reflection.trim()
    ));
    match previous {
        Some(previous) => {
            parts.push(format!("<previous>\n{}\n</previous>", previous.trim()));
            parts.push(format!("<revised>\n{}\n</revised>", text.trim()));
        }
        None => parts.push(format!("<text>\n{}\n</text>", text.trim())),
    }
    parts.join("\n\n")
}

/// The request for session `number`, after every check that could refuse
/// it: AI and Practice feedback on, AI on for the draft's page, a draft and,
/// to compare, an earlier review.
fn feedback_turn(
    state: &AppState,
    number: usize,
    text: &str,
    compare: bool,
) -> CmdResult<(FeedbackRequest, ReviewTurn)> {
    let settings = super::ai::ai_settings(state);
    let refuse = |m: &str| Err(CommandError::Invalid(m.into()));
    if !settings.enabled {
        return refuse("Turn on AI in Settings › AI to get feedback.");
    }
    if state.settings.get()["practice"]["feedback"].as_bool() != Some(true) {
        return refuse("Turn on feedback in Practice first.");
    }
    let practice = state
        .practice
        .get()
        .ok_or_else(|| CommandError::Invalid("There's no active plan.".into()))?;
    let session = number
        .checked_sub(1)
        .and_then(|i| practice.plan.sessions.get(i))
        .ok_or_else(|| CommandError::Invalid("That session isn't in the plan.".into()))?;
    let Some(draft) = practice.drafts.get(&number) else {
        return refuse("Start this session first.");
    };
    if !state.ai_off.is_on(draft) {
        return refuse("AI is off for this draft, so Still won't send it anywhere.");
    }
    if text.trim().is_empty() {
        return refuse("There's no text to review yet.");
    }
    if text.len() > MAX_EXCERPT_BYTES {
        return refuse("Feedback takes at most 32 KB of text; select a passage instead.");
    }
    let previous = if compare {
        match practice.reviews.get(&number) {
            Some(r) => Some(r.excerpt.clone()),
            None => return refuse("Get feedback first, then revise and compare."),
        }
    } else {
        None
    };
    let provider = providers::resolve(&settings, &settings.on_demand_model)
        .map_err(|e| CommandError::Invalid(e.to_string()))?;
    let instructions = if compare {
        COMPARE_INSTRUCTIONS
    } else {
        REVIEW_INSTRUCTIONS
    };
    let prompt = feedback_prompt(session, text, previous.as_deref());
    let label = if provider.label.trim().is_empty() {
        format!("{:?}", provider.kind)
    } else {
        provider.label.clone()
    };
    let request = FeedbackRequest {
        provider: label,
        model: settings.on_demand_model.model.clone(),
        instructions: instructions.into(),
        prompt: prompt.clone(),
    };
    let turn = ReviewTurn {
        provider,
        model: settings.on_demand_model.model.clone(),
        instructions: instructions.into(),
        prompt,
        tools: vec![],
        timeout_secs: 180,
    };
    Ok((request, turn))
}

/// What `practice_feedback` would send for the same arguments, unsent.
#[tauri::command]
pub fn practice_feedback_request(
    state: State<'_, AppState>,
    number: usize,
    text: String,
    compare: bool,
) -> CmdResult<FeedbackRequest> {
    Ok(feedback_turn(&state, number, &text, compare)?.0)
}

/// Feedback on session `number`'s draft: one request with no tools, holding
/// what `practice_feedback_request` showed, whose answer the window checks
/// against `text` before keeping any of it. A failure changes nothing.
#[tauri::command]
pub async fn practice_feedback(
    state: State<'_, AppState>,
    models: State<'_, super::ai::Models>,
    number: usize,
    text: String,
    compare: bool,
) -> CmdResult<String> {
    let (_, turn) = feedback_turn(&state, number, &text, compare)?;
    let out = models
        .0
        .review(turn, CancelToken::new())
        .await
        .map_err(|e| CommandError::Invalid(e.to_string()))?;
    Ok(out.final_message)
}

/// Keeps session `number`'s latest review, replacing the one before, or
/// clears it with `None`.
#[tauri::command]
pub fn practice_set_review(
    app: AppHandle,
    state: State<'_, AppState>,
    number: usize,
    review: Option<Review>,
) -> CmdResult<Option<Practice>> {
    if let Some(r) = &review {
        r.validate()?;
    }
    let next = state.practice.update(|slot| {
        let p = slot
            .as_mut()
            .ok_or_else(|| CommandError::Invalid("There's no active plan.".into()))?;
        if number < 1 || number > p.plan.sessions.len() {
            return Err(CommandError::Invalid(
                "That session isn't in the plan.".into(),
            ));
        }
        match review {
            Some(r) => p.reviews.insert(number, r),
            None => p.reviews.remove(&number),
        };
        Ok(())
    })?;
    changed(&app, &next);
    Ok(next)
}

/// Pins one takeaway to show beside later exercises, replacing any other,
/// or unpins it with `None`.
#[tauri::command]
pub fn practice_pin(
    app: AppHandle,
    state: State<'_, AppState>,
    pinned: Option<Pinned>,
) -> CmdResult<Option<Practice>> {
    let next = state.practice.update(|slot| {
        let p = slot
            .as_mut()
            .ok_or_else(|| CommandError::Invalid("There's no active plan.".into()))?;
        if let Some(pin) = &pinned {
            if pin.text.trim().is_empty() || pin.text.len() > 500 {
                return Err(CommandError::Invalid(
                    "A takeaway is one short line.".into(),
                ));
            }
            if pin.session < 1 || pin.session > p.plan.sessions.len() {
                return Err(CommandError::Invalid(
                    "That session isn't in the plan.".into(),
                ));
            }
        }
        p.pinned = pinned;
        Ok(())
    })?;
    changed(&app, &next);
    Ok(next)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_review_prompt_holds_only_the_session_and_the_chosen_text() {
        let session = Session {
            title: "The toll".into(),
            exercise: "End on a gesture.".into(),
            focus: Some("A decision made visible.".into()),
            reflection: "Can a reader tell what he decided?".into(),
            revisit: None,
        };
        let review = feedback_prompt(&session, "He dipped his pen.", None);
        assert_eq!(
            review,
            "<exercise>\nEnd on a gesture.\n</exercise>\n\n<focus>\nA decision made visible.\n</focus>\n\n<question>\nCan a reader tell what he decided?\n</question>\n\n<text>\nHe dipped his pen.\n</text>"
        );
        // Without a focus, the question is the criterion, and the session's
        // title, which Still chose, isn't sent.
        let plain = Session {
            focus: None,
            ..session
        };
        let compare = feedback_prompt(
            &plain,
            "He wrote the boy's name under Arrivals.",
            Some("He dipped his pen."),
        );
        assert!(!compare.contains("<focus>") && !compare.contains("The toll"));
        assert!(compare.ends_with("<previous>\nHe dipped his pen.\n</previous>\n\n<revised>\nHe wrote the boy's name under Arrivals.\n</revised>"));
    }
}
