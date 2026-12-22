//! The Style check command (ARCHITECTURE.md section 4), a thin wrapper over
//! the writer-rules crate.

use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StyleFinding {
    rule: &'static str,
    label: &'static str,
    /// Offsets in Unicode scalar values into the checked text, end exclusive.
    start: usize,
    end: usize,
    original: String,
    suggestion: Option<String>,
    message: String,
}

/// Findings for one paragraph. Async so it runs off the main thread.
#[tauri::command]
pub async fn check_style(text: String, language: String) -> Vec<StyleFinding> {
    writer_rules::check(&text, &language)
        .into_iter()
        .map(|f| StyleFinding {
            rule: f.rule,
            label: f.label,
            start: f.start,
            end: f.end,
            original: f.original,
            suggestion: f.suggestion,
            message: f.message,
        })
        .collect()
}
