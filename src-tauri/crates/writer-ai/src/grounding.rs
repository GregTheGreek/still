// Adapted from Textus (https://github.com/CatVinci-Studio/Textus), src-tauri/crates/ai/src/paper/grounding.rs, commit e25b701.
// Copyright (c) 2026 CatVinci Studio and the Textus contributors. MIT License; see THIRD_PARTY_NOTICES.md.

//! Deterministic checks that a quotation or figure appears in what a source
//! said (section 10): text is compared as letters and digits only, and
//! numbers are normalized ("1,200" is "1200", "3,5" is "3.5", "2 million"
//! is "2000000").

use regex::Regex;
use std::collections::HashSet;
use std::sync::LazyLock;

const EXCERPT_CHARS: usize = 400;
const EXCERPT_MIN_SCORE: usize = 12;
const FIGURE_WEIGHT: usize = 8;

fn plain(text: &str) -> String {
    crate::util::normalize(text)
}

/// Whether `quote` appears in `words`, ignoring punctuation, case and spacing.
pub fn has_quote(words: &str, quote: &str) -> bool {
    let quote = plain(quote);
    quote.is_empty() || plain(words).contains(&quote)
}

static NUMBER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+,\d{1,2}\b|\d+(?:\.\d+)?)(?:\s?(万|亿|(?i:thousand|million|billion)\b))?").unwrap()
});

static CITATION: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\[\^?\d{1,3}\](?:\([^)\s]*\))?").unwrap());

/// A written number as one canonical value.
fn figure_value(digits: &str, scale: Option<&str>) -> Option<String> {
    let decimal_comma =
        !digits.contains('.') && digits.split(',').nth(1).is_some_and(|d| d.len() < 3);
    let plain = if decimal_comma {
        digits.replace(',', ".")
    } else {
        digits.replace(',', "")
    };
    let times: u64 = match scale.map(str::to_lowercase).as_deref() {
        Some("万") => 10_000,
        Some("亿") => 100_000_000,
        Some("thousand") => 1_000,
        Some("million") => 1_000_000,
        Some("billion") => 1_000_000_000,
        _ => 1,
    };
    let value: f64 = plain.parse().ok()?;
    let scaled = value * times as f64;
    let mut text = if scaled.fract() == 0.0 && scaled < 1e18 {
        format!("{}", scaled as u64)
    } else if times == 1 {
        plain
    } else {
        format!("{scaled}")
    };
    if text.contains('.') {
        text = text.trim_end_matches('0').trim_end_matches('.').to_string();
    }
    Some(text)
}

/// Figures in a text with how each was written; numbers under ten are
/// left out, being too common to check.
fn figures_written(text: &str) -> Vec<(String, String)> {
    let text = CITATION.replace_all(text, " ");
    let mut out: Vec<(String, String)> = Vec::new();
    for c in NUMBER.captures_iter(&text) {
        let Some(figure) = figure_value(&c[1], c.get(2).map(|m| m.as_str())) else {
            continue;
        };
        let small = !figure.contains('.') && figure.parse::<u64>().is_ok_and(|n| n < 10);
        if !small && !out.iter().any(|(f, _)| *f == figure) {
            out.push((figure, c[0].trim().to_string()));
        }
    }
    out
}

pub fn figures(text: &str) -> Vec<String> {
    figures_written(text).into_iter().map(|(f, _)| f).collect()
}

/// Figures in `text`, as written, that none of `words` give.
pub fn missing_figures(text: &str, words: &[&str]) -> Vec<String> {
    let given: HashSet<String> = words.iter().flat_map(|w| figures(w)).collect();
    figures_written(text)
        .into_iter()
        .filter(|(f, _)| !given.contains(f))
        .map(|(_, written)| written)
        .collect()
}

fn pairs(text: &str) -> HashSet<(char, char)> {
    let chars: Vec<char> = plain(text).chars().collect();
    chars.windows(2).map(|w| (w[0], w[1])).collect()
}

/// A page's sentences, for excerpts.
fn split(text: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut start = 0;
    let mut chars = text.char_indices().peekable();
    while let Some((i, c)) = chars.next() {
        let next_is_space = chars.peek().is_none_or(|(_, n)| n.is_whitespace());
        if matches!(c, '。' | '！' | '？' | '\n') || (matches!(c, '.' | '!' | '?') && next_is_space)
        {
            let end = i + c.len_utf8();
            out.push(text[start..end].trim());
            start = end;
        }
    }
    out.push(text[start..].trim());
    out.retain(|s| !s.is_empty());
    out
}

/// The passage of `words` closest to what `said` claims: the sentence
/// sharing its figures and most of its letter pairs, or None when nothing
/// is close enough.
pub fn excerpt(words: &str, said: &str) -> Option<String> {
    let wanted_pairs = pairs(said);
    let wanted_figures = figures(said);
    let list = split(words);
    let score = |p: &str| {
        let figures = figures(p)
            .iter()
            .filter(|f| wanted_figures.contains(f))
            .count();
        figures * FIGURE_WEIGHT + pairs(p).intersection(&wanted_pairs).count()
    };
    let (best, top) = list
        .iter()
        .enumerate()
        .map(|(i, p)| (i, score(p)))
        .max_by_key(|&(i, s)| (s, std::cmp::Reverse(i)))?;
    if top < EXCERPT_MIN_SCORE {
        return None;
    }
    let mut text = list[best].to_string();
    if text.chars().count() < EXCERPT_CHARS / 2 {
        if let Some(next) = list.get(best + 1) {
            text.push(' ');
            text.push_str(next);
        }
    }
    Some(crate::util::clip(&text, EXCERPT_CHARS).to_string())
}

/// `check_quote`'s verdict on a quotation or figure against a page.
#[derive(Clone, Debug, PartialEq)]
pub enum Check {
    Found,
    /// The words are there but these figures differ.
    FiguresDiffer(Vec<String>),
    /// Not found; the closest passage, if any.
    NotFound(Option<String>),
}

pub fn check(page: &str, quote: &str) -> Check {
    if has_quote(page, quote) {
        return Check::Found;
    }
    let missing = missing_figures(quote, &[page]);
    let close = excerpt(page, quote);
    if !missing.is_empty() && close.is_some() {
        Check::FiguresDiffer(missing)
    } else {
        Check::NotFound(close)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quotes_match_ignoring_punctuation_and_case() {
        assert!(has_quote(
            "He said: \"We will NOT go back,\" twice.",
            "we will not go back"
        ));
        assert!(!has_quote("We will go back.", "we will not go back"));
    }

    #[test]
    fn figures_are_normalized() {
        assert_eq!(figures("about 1,200 people"), ["1200"]);
        assert_eq!(figures("3,5 Prozent"), ["3.5"]);
        assert_eq!(figures("2.5 million homes and 4 cats"), ["2500000"]);
        assert_eq!(figures("1,200,000.50 euros"), ["1200000.5"]);
        assert!(missing_figures("rose by 1.2 million", &["rose by 1,200,000 units"]).is_empty());
        assert_eq!(missing_figures("rose by 14%", &["rose by 12%"]), ["14"]);
    }

    #[test]
    fn a_wrong_figure_is_told_apart_from_a_missing_quote() {
        let page = "The survey of 2,000 workers found that remote staff were twice as likely to report burnout. Other findings followed.";
        assert_eq!(
            check(page, "remote staff were twice as likely to report burnout"),
            Check::Found
        );
        assert!(
            matches!(check(page, "a survey of 3,000 workers found remote staff burnout"), Check::FiguresDiffer(f) if f == ["3,000"])
        );
        assert!(matches!(
            check(page, "penguins prefer cold water"),
            Check::NotFound(None)
        ));
    }
}
