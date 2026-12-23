//! The Style check and Syntax Highlight commands (ARCHITECTURE.md section
//! 4), thin wrappers over the writer-rules crate.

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

/// One Syntax Highlight word; offsets as for `StyleFinding`.
#[derive(Serialize)]
pub struct SyntaxWord {
    start: usize,
    end: usize,
    /// "adjective", "noun", "adverb", "verb" or "conjunction".
    part: Option<&'static str>,
    /// Whether the paragraph uses the word again.
    repeated: bool,
}

/// Syntax Highlight for one paragraph, from Apple's on-device tagger.
#[tauri::command]
pub async fn syntax_highlight(text: String) -> Vec<SyntaxWord> {
    writer_rules::syntax::highlight(&text)
        .into_iter()
        .map(|h| SyntaxWord {
            start: h.start,
            end: h.end,
            part: h.part.map(|p| p.name()),
            repeated: h.repeated,
        })
        .collect()
}
