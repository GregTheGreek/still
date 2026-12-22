// Adapted from Textus (https://github.com/CatVinci-Studio/Textus), src-tauri/crates/ai/src/rules/en.rs and en/style.rs, commit e25b701.
// Copyright (c) 2026 CatVinci Studio and the Textus contributors. MIT License; see THIRD_PARTY_NOTICES.md.

//! English style: filler words, redundant phrases, wordy phrases and words
//! with a plainer alternative. None inside quotations.

use crate::text::{find_phrase, match_case, Text};
use crate::Out;
use std::sync::LazyLock;

pub fn run(t: &Text, out: &mut Out) {
    filler(t, out);
    replacements(t, out, "en.redundant", REDUNDANT, |to| {
        format!("Redundant: “{to}” says it.")
    });
    replacements(t, out, "en.wordy", WORDY, |to| {
        format!("Wordy: “{to}” says the same.")
    });
    replacements(t, out, "en.plain", plain_words(), |to| {
        format!("Plain English: “{to}”.")
    });
}

/// Words that rarely add meaning. Flagged without a replacement: the writer
/// decides whether the sentence works without them.
pub const FILLER: &[&str] = &[
    "actually",
    "basically",
    "certainly",
    "definitely",
    "essentially",
    "extremely",
    "honestly",
    "just",
    "kind of",
    "literally",
    "obviously",
    "quite",
    "rather",
    "really",
    "simply",
    "somewhat",
    "sort of",
    "totally",
    "truly",
    "utterly",
    "very",
];

/// Phrases that say one thing twice, and the word that says it once.
pub const REDUNDANT: &[(&str, &str)] = &[
    ("absolutely essential", "essential"),
    ("added bonus", "bonus"),
    ("advance warning", "warning"),
    ("ask the question", "ask"),
    ("close proximity", "proximity"),
    ("collaborate together", "collaborate"),
    ("completely eliminate", "eliminate"),
    ("completely finished", "finished"),
    ("consensus of opinion", "consensus"),
    ("current trend", "trend"),
    ("exact same", "same"),
    ("final outcome", "outcome"),
    ("free gift", "gift"),
    ("future plans", "plans"),
    ("join together", "join"),
    ("merge together", "merge"),
    ("new innovation", "innovation"),
    ("past experience", "experience"),
    ("repeat again", "repeat"),
    ("return back", "return"),
    ("revert back", "revert"),
    ("still remains", "remains"),
    ("sum total", "total"),
    ("true fact", "fact"),
    ("unexpected surprise", "surprise"),
    ("unintended mistake", "mistake"),
    ("usual custom", "custom"),
];

pub const WORDY: &[(&str, &str)] = &[
    ("in order to", "to"),
    ("a number of", "some"),
    ("at this point in time", "now"),
    ("at the present time", "now"),
    ("prior to", "before"),
    ("due to the fact that", "because"),
    ("owing to the fact that", "because"),
    ("in light of the fact that", "because"),
    ("in the event that", "if"),
    ("with regard to", "about"),
    ("in spite of the fact that", "although"),
    ("despite the fact that", "although"),
    ("for the purpose of", "for"),
    ("has the ability to", "can"),
    ("in the near future", "soon"),
    ("a large number of", "many"),
    ("the majority of", "most"),
    ("on a daily basis", "daily"),
    ("in close proximity to", "near"),
    ("until such time as", "until"),
    ("each and every", "every"),
    ("first and foremost", "first"),
    ("end result", "result"),
    ("past history", "history"),
    ("advance planning", "planning"),
    ("basic fundamentals", "fundamentals"),
];

/// en.filler: filler words, flagged only.
fn filler(t: &Text, out: &mut Out) {
    for word in FILLER {
        for (a, b) in find_phrase(t, word) {
            if !t.in_quotes(a, b) {
                out.add(
                    "en.filler",
                    a,
                    b,
                    None,
                    format!("Filler: does the sentence need “{}”?", t.slice(a, b)),
                );
            }
        }
    }
}

/// Every phrase of `list` found in `t`, with its replacement cased to match.
fn replacements(
    t: &Text,
    out: &mut Out,
    rule: &'static str,
    list: &[(&str, &str)],
    why: impl Fn(&str) -> String,
) {
    for (from, to) in list {
        for (a, b) in find_phrase(t, from) {
            if t.in_quotes(a, b) {
                continue;
            }
            let fixed = match_case(&t.slice(a, b), to);
            out.add(rule, a, b, Some(fixed), why(to));
        }
    }
}

/// The plain-words list (plainlanguage.gov archive, public domain):
/// (avoid, prefer: the first alternative).
pub fn plain_words() -> &'static [(&'static str, &'static str)] {
    static LIST: LazyLock<Vec<(&'static str, &'static str)>> = LazyLock::new(|| {
        include_str!("../data/en-plain-words.csv")
            .lines()
            .skip(1)
            .filter_map(|line| {
                let (avoid, rest) = line.split_once(',')?;
                let prefer = rest.trim_start_matches('"');
                let first = prefer.split([',', '"', '(', ';']).next()?.trim();
                (!avoid.contains('/') && !first.is_empty() && !avoid.is_empty())
                    .then_some((avoid.trim(), first))
            })
            .collect()
    });
    &LIST
}
