// Adapted from Textus (https://github.com/CatVinci-Studio/Textus), src-tauri/crates/ai/src/rules/mod.rs, commit e25b701.
// Copyright (c) 2026 CatVinci Studio and the Textus contributors. MIT License; see THIRD_PARTY_NOTICES.md.

//! Still's Style check (ARCHITECTURE.md section 4): deterministic English
//! rules that underline filler words, redundant phrases, doubled words and
//! wordy phrases with a plainer alternative. It never changes the text and
//! makes no network calls. `syntax` tags parts of speech for Syntax
//! Highlight.

pub mod detect;
pub mod en;
pub mod registry;
pub mod shared;
pub mod syntax;
pub mod text;

use text::Text;

/// One underline. Offsets count Unicode scalar values (Rust `char`s) in the
/// checked paragraph, end exclusive.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Finding {
    pub rule: &'static str,
    /// What the tooltip calls it: "Filler", "Wordy"…
    pub label: &'static str,
    pub start: usize,
    pub end: usize,
    pub original: String,
    /// The plainer wording, or None when the finding only flags.
    pub suggestion: Option<String>,
    pub message: String,
}

/// Collects a rule's findings, dropping any that touch a protected span.
pub struct Out<'a> {
    t: &'a Text,
    pub found: Vec<Finding>,
}

impl<'a> Out<'a> {
    pub fn new(t: &'a Text) -> Self {
        Out {
            t,
            found: Vec::new(),
        }
    }

    pub fn add(
        &mut self,
        rule: &'static str,
        start: usize,
        end: usize,
        suggestion: Option<String>,
        message: impl Into<String>,
    ) {
        if start >= end || end > self.t.len() || self.t.guarded(start, end) {
            return;
        }
        let original = self.t.slice(start, end);
        if suggestion.as_deref() == Some(original.as_str()) {
            return;
        }
        self.found.push(Finding {
            rule,
            label: registry::info(rule).label,
            start,
            end,
            original,
            suggestion,
            message: message.into(),
        });
    }
}

/// Sorted by position; of findings that overlap, the earlier one stays, and
/// at the same place the longer one.
pub fn tidy(mut found: Vec<Finding>) -> Vec<Finding> {
    found.sort_by_key(|f| (f.start, std::cmp::Reverse(f.end)));
    let mut kept: Vec<Finding> = Vec::new();
    for f in found {
        if kept.iter().all(|k| f.start >= k.end || f.end <= k.start) {
            kept.push(f);
        }
    }
    kept
}

/// The Style check's findings for one paragraph in `language` (an ISO 639-1
/// code). Only English is checked; other languages, and paragraphs that
/// don't read as English, get none.
pub fn check(text: &str, language: &str) -> Vec<Finding> {
    if language != "en" || !detect::is_english(text) {
        return Vec::new();
    }
    let t = Text::new(text);
    let mut out = Out::new(&t);
    shared::doubled_word(&t, &mut out);
    en::run(&t, &mut out);
    tidy(out.found)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// (rule, original, suggestion) of each finding.
    fn hits(text: &str) -> Vec<(&'static str, String, Option<String>)> {
        check(text, "en")
            .into_iter()
            .map(|f| (f.rule, f.original, f.suggestion))
            .collect()
    }

    fn one(
        rule: &'static str,
        original: &str,
        suggestion: Option<&str>,
    ) -> Vec<(&'static str, String, Option<String>)> {
        vec![(rule, original.to_string(), suggestion.map(str::to_string))]
    }

    #[test]
    fn doubled_words_with_their_guards() {
        assert_eq!(
            hits("Check the the value."),
            one("shared.doubled-word", "the the", Some("the"))
        );
        for ok in [
            "She had had enough.",
            "He said that that was fine.",
            "We flew to Bora Bora.",
            "It was the end. The next day came.",
        ] {
            assert!(hits(ok).is_empty(), "{ok}");
        }
    }

    #[test]
    fn wordy_and_redundant_phrases_get_the_short_form_in_matching_case() {
        assert_eq!(
            hits("In order to start, we waited."),
            one("en.wordy", "In order to", Some("To"))
        );
        assert_eq!(
            hits("It was an added bonus."),
            one("en.redundant", "added bonus", Some("bonus"))
        );
        assert_eq!(
            hits("We met PRIOR TO noon."),
            one("en.wordy", "PRIOR TO", Some("BEFORE"))
        );
    }

    #[test]
    fn filler_words_are_flagged_without_a_replacement() {
        assert_eq!(
            hits("It was basically done."),
            one("en.filler", "basically", None)
        );
        // Whole words only: "justice" is not "just".
        assert!(hits("Justice was served.").is_empty());
    }

    #[test]
    fn plain_words_come_from_the_public_domain_list() {
        assert_eq!(
            hits("We will accomplish this."),
            one("en.plain", "accomplish", Some("carry out"))
        );
        assert!(en::plain_words().len() > 150);
    }

    #[test]
    fn quotations_code_and_links_are_left_alone() {
        assert!(hits("He said “in order to win” and left.").is_empty());
        assert!(hits("Run `the the` in https://example.com/in-order-to now.").is_empty());
    }

    #[test]
    fn overlapping_findings_keep_one() {
        let found = check("In close proximity to the house.", "en");
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].original, "In close proximity to");
        assert_eq!(found[0].suggestion.as_deref(), Some("Near"));
    }

    #[test]
    fn offsets_count_chars_not_bytes() {
        let found = check("Café owners basically agree.", "en");
        assert_eq!((found[0].start, found[0].end), (12, 21));
    }

    #[test]
    fn other_languages_get_nothing() {
        assert!(check("Check the the value.", "fr").is_empty());
        assert!(check("El gato es muy muy grande y está en la casa.", "en").is_empty());
    }
}
