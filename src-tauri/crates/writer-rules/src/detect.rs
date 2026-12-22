// Adapted from Textus (https://github.com/CatVinci-Studio/Textus), src-tauri/crates/ai/src/rules/detect.rs, commit e25b701.
// Copyright (c) 2026 CatVinci Studio and the Textus contributors. MIT License; see THIRD_PARTY_NOTICES.md.

//! Whether a paragraph is English. The Style check is English only, so text
//! in another language gets no findings rather than wrong ones.

use crate::text::is_latin_letter;
use unicode_segmentation::UnicodeSegmentation;

/// Common words of each language the English check could mistake for
/// English, English first. A paragraph is English when it shares more words
/// with English than with any other list.
const WORDS: &[(&str, &[&str])] = &[
    (
        "en",
        &[
            "the", "and", "is", "are", "was", "were", "of", "to", "in", "that", "it", "with",
            "for", "this", "not", "you", "he", "she", "they", "we", "have", "has", "be", "on",
            "at", "but", "or", "an", "as", "by", "from", "which", "what", "there", "their", "will",
            "would", "can",
        ],
    ),
    (
        "es",
        &[
            "el", "la", "los", "las", "es", "que", "de", "y", "en", "un", "una", "por", "con",
            "para", "como", "pero",
        ],
    ),
    (
        "fr",
        &[
            "le", "la", "les", "est", "et", "des", "une", "un", "que", "qui", "pour", "dans",
            "pas", "avec", "sur", "mais",
        ],
    ),
    (
        "de",
        &[
            "der", "die", "das", "und", "ist", "nicht", "ein", "eine", "mit", "zu", "den", "von",
            "auch", "sich", "auf",
        ],
    ),
    (
        "pt",
        &[
            "o", "os", "as", "é", "que", "de", "e", "um", "uma", "não", "com", "para", "por",
            "mas", "uma",
        ],
    ),
];

/// Whether `text` reads as English: mostly Latin letters, and more common
/// English words than any other language's. Too short to tell (under three
/// words) counts as English, since a short English phrase is the usual case.
pub fn is_english(text: &str) -> bool {
    let (mut latin, mut other) = (0usize, 0usize);
    for c in text.chars().filter(|c| c.is_alphabetic()) {
        if is_latin_letter(c) {
            latin += 1;
        } else {
            other += 1;
        }
    }
    if latin <= other {
        return false;
    }
    let words: Vec<String> = text.unicode_words().map(str::to_lowercase).collect();
    if words.len() < 3 {
        return true;
    }
    let score = |list: &[&str]| words.iter().filter(|w| list.contains(&w.as_str())).count();
    let english = score(WORDS[0].1);
    WORDS[1..].iter().all(|(_, list)| english >= score(list)) && (english > 0 || words.len() < 6)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tells_english_from_its_neighbours() {
        assert!(is_english("The cat sat on the mat, and it was warm."));
        assert!(is_english("Basically fine."));
        assert!(!is_english("El gato está en la casa y es muy grande."));
        assert!(!is_english("Le chat est dans la maison et il dort."));
        assert!(!is_english("Die Katze ist nicht in dem Haus und schläft."));
        assert!(!is_english("雨下了一整夜，楼道里的灯坏了两盏。"));
    }
}
