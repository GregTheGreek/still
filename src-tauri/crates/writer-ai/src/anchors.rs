// Adapted from Textus (https://github.com/CatVinci-Studio/Textus), src-tauri/crates/ai/src/doc_blocks.rs (check_target), commit e25b701.
// Copyright (c) 2026 CatVinci Studio and the Textus contributors. MIT License; see THIRD_PARTY_NOTICES.md.

//! What reaches the margin (section 8): a comment must name a sentence under
//! review and quote it exactly once, must not repeat a card already on the
//! block, and the block gets at most a few cards.

use std::collections::HashSet;

use crate::sentences::{clean_label, Sentence};
use crate::util::{clip, words};
use crate::Feedback;

/// Characters of context kept on each side of a quote, for placing the card
/// again on open (section 9).
const CONTEXT: usize = 32;

/// A quote placed in the block's plain text, with its surroundings.
#[derive(Clone, Debug, PartialEq)]
pub struct Anchored {
    pub quote: String,
    pub before: String,
    pub after: String,
}

/// Places `quote` in the sentence `label` names, among `sentences` (those
/// under review), within `block_text`. The error tells the model how to fix
/// the comment.
pub fn anchor(
    block_text: &str,
    sentences: &[Sentence],
    label: &str,
    quote: &str,
) -> Result<Anchored, String> {
    let label = clean_label(label);
    let Some(sentence) = sentences.iter().find(|s| s.label == label) else {
        let known: Vec<&str> = sentences.iter().map(|s| s.label.as_str()).collect();
        return Err(format!(
            "`sentence` must be one of the labels shown before the sentences under review ({}), not {label:?}.",
            known.join(", ")
        ));
    };
    let quote = quote.trim();
    if quote.is_empty() {
        return Err(format!(
            "`quote` is empty; copy the words the comment is about exactly from sentence {label}."
        ));
    }
    let mut found = sentence.text.match_indices(quote);
    let (Some((at, _)), None) = (found.next(), found.next()) else {
        return Err(format!(
            "`quote` must be words copied exactly from sentence {label}, occurring there once: {quote:?} {}.",
            if sentence.text.contains(quote) {
                "occurs more than once; quote a few more words"
            } else {
                "is not in it"
            }
        ));
    };
    let start = sentence.start + at;
    let end = start + quote.len();
    let before: String = block_text[..start].chars().rev().take(CONTEXT).collect();
    Ok(Anchored {
        quote: quote.to_string(),
        before: before.chars().rev().collect(),
        after: clip(&block_text[end..], CONTEXT).to_string(),
    })
}

/// Whether a comment repeats a card already on the block, open or
/// dismissed: same reviewer, same quote, and comment words that overlap by
/// more than 60%.
pub fn repeats(existing: &[Feedback], reviewer: &str, quote: &str, comment: &str) -> bool {
    let new: HashSet<String> = words(comment).into_iter().collect();
    existing.iter().any(|card| {
        if card.reviewer != reviewer || card.quote != quote {
            return false;
        }
        let old: HashSet<String> = words(&card.comment).into_iter().collect();
        let smaller = new.len().min(old.len());
        smaller == 0 || new.intersection(&old).count() as f64 / smaller as f64 > 0.6
    })
}

/// The cards already on a block: those whose quote is in its text.
pub fn on_block<'a>(cards: &'a [Feedback], block_text: &str) -> Vec<&'a Feedback> {
    cards
        .iter()
        .filter(|c| !c.quote.is_empty() && block_text.contains(&c.quote))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sentences::sentences;

    const TEXT: &str = "Remote work is popular. Remote workers are three times more likely to burn out. I disagree with three.";

    #[test]
    fn a_quote_is_placed_in_its_sentence_with_context() {
        let s = sentences("k3f9", TEXT);
        let a = anchor(TEXT, &s, "[#k3f9.2]", "three times more likely").unwrap();
        assert_eq!(a.quote, "three times more likely");
        assert_eq!(a.before, " is popular. Remote workers are ");
        assert_eq!(a.after, " to burn out. I disagree with th");
    }

    #[test]
    fn the_quote_counts_once_in_the_named_sentence_not_the_block() {
        // "three" is in sentences 2 and 3, but once in sentence 3.
        let s = sentences("k3f9", TEXT);
        let a = anchor(TEXT, &s, "k3f9.3", "three").unwrap();
        assert!(a.before.ends_with("I disagree with "));
        let err = anchor(TEXT, &s, "k3f9.2", "e").unwrap_err();
        assert!(err.contains("more than once"));
    }

    #[test]
    fn a_wrong_label_or_a_paraphrase_is_sent_back() {
        let s = sentences("k3f9", TEXT);
        // A small model put the sentence where the label belongs.
        assert!(anchor(TEXT, &s, "Remote work is popular.", "popular").is_err());
        assert!(anchor(TEXT, &s, "k3f9.4", "three").is_err());
        assert!(anchor(TEXT, &s, "k3f9.2", "3x more likely").is_err());
        // Only the sentences under review count.
        assert!(anchor(TEXT, &s[..1], "k3f9.2", "three times").is_err());
    }

    fn card(reviewer: &str, quote: &str, comment: &str) -> Feedback {
        Feedback {
            id: "f".into(),
            reviewer: reviewer.into(),
            kind: "statistic".into(),
            quote: quote.into(),
            before: String::new(),
            after: String::new(),
            comment: comment.into(),
            sources: vec![],
            confidence: 0.8,
            status: crate::FeedbackStatus::Dismissed,
            created: String::new(),
        }
    }

    #[test]
    fn a_repeat_needs_the_same_reviewer_quote_and_most_words() {
        let old = [card("claims", "three times", "This figure needs a source.")];
        assert!(repeats(
            &old,
            "claims",
            "three times",
            "This figure needs a source, it reads as precise."
        ));
        assert!(!repeats(
            &old,
            "claims",
            "three times",
            "Is burnout measured the same way for both groups?"
        ));
        assert!(!repeats(
            &old,
            "reasoning",
            "three times",
            "This figure needs a source."
        ));
        assert!(!repeats(
            &old,
            "claims",
            "burn out",
            "This figure needs a source."
        ));
    }
}
