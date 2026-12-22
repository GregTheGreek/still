// Adapted from Textus (https://github.com/CatVinci-Studio/Textus), src-tauri/crates/ai/src/rules/shared.rs, commit e25b701.
// Copyright (c) 2026 CatVinci Studio and the Textus contributors. MIT License; see THIRD_PARTY_NOTICES.md.

//! Rules that hold whatever the language: doubled words.

use crate::text::{is_latin_letter, Text};
use crate::Out;

/// Doubled words that are grammatical or idiomatic in English.
const DOUBLING_ALLOWED: &[&str] = &[
    "had", "that", "is", "do", "does", "did", "very", "so", "no", "ha", "bye", "now", "there",
    "really", "far", "knock", "tut", "chop", "boo", "hush", "pom", "yeah",
];

/// shared.doubled-word: "the the" -> "the". A capitalised pair is a name
/// ("Bora Bora"), and a few doublings are grammar ("had had").
pub fn doubled_word(t: &Text, out: &mut Out) {
    for ((a1, b1), (a2, b2)) in t.spaced_word_pairs() {
        let w1 = t.slice(a1, b1);
        let w2 = t.slice(a2, b2);
        if w1.to_lowercase() != w2.to_lowercase() {
            continue;
        }
        let alphabetic = w1
            .chars()
            .all(|c| is_latin_letter(c) || c == '\'' || c == '’');
        if !alphabetic || DOUBLING_ALLOWED.contains(&w1.to_lowercase().as_str()) {
            continue;
        }
        let cap = |w: &str| w.chars().next().is_some_and(char::is_uppercase);
        if cap(&w1) && cap(&w2) {
            continue;
        }
        out.add(
            "shared.doubled-word",
            a1,
            b2,
            Some(w1.clone()),
            format!("“{w1}” is written twice."),
        );
    }
}
