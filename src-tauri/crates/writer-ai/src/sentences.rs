// Adapted from Textus (https://github.com/CatVinci-Studio/Textus), src-tauri/crates/ai/src/doc_blocks/sentences.rs, commit e25b701.
// Copyright (c) 2026 CatVinci Studio and the Textus contributors. MIT License; see THIRD_PARTY_NOTICES.md.

//! A block's sentences, split on Unicode's sentence boundaries (UAX #29).
//! Writer splits the block's plain text, not its Markdown, so a quote in a
//! sentence maps straight to editor positions (section 8).

use regex::Regex;
use std::sync::LazyLock;
use unicode_segmentation::UnicodeSegmentation;

/// Text a sentence boundary can't fall inside: a web address.
static INLINE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"https?://[^\s)\]>]+").unwrap());

/// One sentence of a block: its label (`k3f9.2`), where it starts in the
/// block's plain text (bytes), and its text without trailing whitespace.
#[derive(Clone, Debug, PartialEq)]
pub struct Sentence {
    pub label: String,
    pub start: usize,
    pub text: String,
}

/// The sentences of `text`, labelled `<block>.1`, `<block>.2`…
pub fn sentences(block: &str, text: &str) -> Vec<Sentence> {
    let inline: Vec<(usize, usize)> = INLINE
        .find_iter(text)
        .map(|m| (m.start(), m.end()))
        .collect();
    let inside = |at: usize| inline.iter().any(|&(s, e)| s < at && at < e);
    let mut spans: Vec<(usize, usize)> = Vec::new();
    for (start, piece) in text.split_sentence_bound_indices() {
        let end = start + piece.len();
        // Whitespace alone, or a cut inside an address, belongs to the
        // sentence before it.
        match spans.last_mut() {
            Some(last) if piece.trim().is_empty() || inside(start) => last.1 = end,
            _ => spans.push((start, end)),
        }
    }
    spans
        .into_iter()
        .filter(|&(s, e)| !text[s..e].trim().is_empty())
        .enumerate()
        .map(|(i, (s, e))| {
            let lead = text[s..e].len() - text[s..e].trim_start().len();
            Sentence {
                label: format!("{block}.{}", i + 1),
                start: s + lead,
                text: text[s + lead..e].trim_end().to_string(),
            }
        })
        .collect()
}

/// A label as a model may write it (`k3f9.2`, `#k3f9.2` or `[#k3f9.2]`).
pub fn clean_label(label: &str) -> &str {
    label
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim_start_matches('#')
        .trim()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn texts(text: &str) -> Vec<String> {
        sentences("b", text).into_iter().map(|s| s.text).collect()
    }

    #[test]
    fn a_block_splits_into_labelled_sentences() {
        let s = sentences("k3f9", "One thing. Another, e.g. this one! A third?");
        assert_eq!(
            s.iter().map(|s| s.text.as_str()).collect::<Vec<_>>(),
            ["One thing.", "Another, e.g. this one!", "A third?"]
        );
        assert_eq!(s[1].label, "k3f9.2");
        assert_eq!(s[1].start, 11);
    }

    #[test]
    fn cjk_sentences_end_at_their_stops() {
        assert_eq!(
            texts("她说：“走吧。”他没动。窗外下着雨……"),
            ["她说：“走吧。”", "他没动。", "窗外下着雨……"]
        );
    }

    #[test]
    fn a_web_address_does_not_cut_a_sentence() {
        assert_eq!(
            texts("See https://example.com/a.b?c=1 now. Then more."),
            ["See https://example.com/a.b?c=1 now.", "Then more."]
        );
    }

    #[test]
    fn labels_are_cleaned() {
        assert_eq!(clean_label(" [#k3f9.2] "), "k3f9.2");
        assert_eq!(clean_label("#k3f9-2.10"), "k3f9-2.10");
    }
}
