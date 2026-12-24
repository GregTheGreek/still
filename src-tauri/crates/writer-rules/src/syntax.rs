//! Syntax highlight (ARCHITECTURE.md section 4): each word's part of speech,
//! and content words a paragraph repeats. Parts of speech come from Apple's
//! NaturalLanguage framework, which runs on the Mac with no network, and
//! repetition is plain Rust over the tagged words. Linux has no tagger, so
//! there no word gets a part of speech and a repeat is the same word twice
//! in English text, outside a list of function words.

use crate::text::Text;
use std::collections::HashMap;

/// The parts of speech Syntax Highlight colors.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Part {
    Adjective,
    Noun,
    Adverb,
    Verb,
    Conjunction,
}

impl Part {
    pub fn name(self) -> &'static str {
        match self {
            Part::Adjective => "adjective",
            Part::Noun => "noun",
            Part::Adverb => "adverb",
            Part::Verb => "verb",
            Part::Conjunction => "conjunction",
        }
    }
}

/// One word as the tagger read it. Offsets count chars, end exclusive.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Word {
    pub start: usize,
    pub end: usize,
    pub part: Option<Part>,
    /// The dictionary form ("ran" -> "run"), lowercase.
    pub lemma: String,
}

/// One highlighted word: its part of speech, whether the paragraph uses it
/// again, or both.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Highlight {
    pub start: usize,
    pub end: usize,
    pub part: Option<Part>,
    pub repeated: bool,
}

/// Words too common for a repeat to mean anything: forms of the auxiliary
/// verbs and the short adverbs every paragraph needs.
const COMMON: &[&str] = &[
    "be", "have", "do", "will", "would", "can", "could", "shall", "should", "may", "might", "must",
    "not", "so", "too", "then", "there", "here", "now", "also", "very", "more", "most", "only",
    "even", "still", "just", "as", "how", "when", "where", "why", "get", "go", "say", "make",
    "thing", "way", "one",
];

/// Syntax Highlight for one paragraph. Words in code, links, paths and
/// maths are left alone, as the Style check leaves them.
pub fn highlight(text: &str) -> Vec<Highlight> {
    let t = Text::new(text);
    let english = crate::detect::is_english(text);
    #[cfg(target_os = "macos")]
    {
        mark(&t, tag(text, english))
    }
    #[cfg(not(target_os = "macos"))]
    {
        repeats(&t, english)
    }
}

/// Words a paragraph needs however it is written, which `repeats` skips
/// without a tagger to say they aren't content words. Two-letter words are
/// skipped anyway.
#[cfg(any(not(target_os = "macos"), test))]
const FUNCTION_WORDS: &[&str] = &[
    "the",
    "and",
    "but",
    "for",
    "nor",
    "yet",
    "because",
    "although",
    "though",
    "while",
    "unless",
    "until",
    "since",
    "whether",
    "than",
    "that",
    "this",
    "these",
    "those",
    "with",
    "from",
    "into",
    "onto",
    "upon",
    "about",
    "above",
    "below",
    "after",
    "before",
    "over",
    "under",
    "through",
    "between",
    "among",
    "against",
    "during",
    "without",
    "within",
    "around",
    "across",
    "along",
    "behind",
    "beyond",
    "toward",
    "towards",
    "off",
    "out",
    "per",
    "via",
    "its",
    "his",
    "her",
    "hers",
    "him",
    "she",
    "they",
    "them",
    "their",
    "theirs",
    "you",
    "your",
    "yours",
    "our",
    "ours",
    "who",
    "whom",
    "whose",
    "which",
    "what",
    "whatever",
    "are",
    "was",
    "were",
    "been",
    "being",
    "has",
    "had",
    "does",
    "did",
    "doing",
    "having",
    "all",
    "any",
    "each",
    "every",
    "some",
    "such",
    "own",
    "same",
    "other",
    "both",
    "few",
    "many",
    "much",
    "myself",
    "yourself",
    "itself",
    "himself",
    "herself",
    "themselves",
    "ourselves",
    "it's",
    "i'm",
    "i've",
    "you're",
    "they're",
    "we're",
    "that's",
    "there's",
    "let's",
    "don't",
    "isn't",
    "can't",
    "won't",
    "didn't",
    "doesn't",
    "wasn't",
    "aren't",
];

/// Syntax Highlight without a tagger: words the paragraph uses twice, by
/// their lowercase form, so "run" and "ran" don't count as one.
#[cfg(any(not(target_os = "macos"), test))]
fn repeats(t: &Text, english: bool) -> Vec<Highlight> {
    if !english {
        return Vec::new();
    }
    let words: Vec<(usize, usize, String)> = t
        .words()
        .into_iter()
        .filter(|&(a, b)| !t.guarded(a, b))
        .map(|(a, b)| (a, b, t.slice(a, b).to_lowercase().replace('’', "'")))
        .filter(|(_, _, w)| {
            w.chars().count() > 2
                && w.chars().any(char::is_alphabetic)
                && !COMMON.contains(&w.as_str())
                && !FUNCTION_WORDS.contains(&w.as_str())
        })
        .collect();
    let mut uses: HashMap<&str, usize> = HashMap::new();
    for (_, _, w) in &words {
        *uses.entry(w.as_str()).or_default() += 1;
    }
    words
        .iter()
        .filter(|(_, _, w)| uses[w.as_str()] > 1)
        .map(|&(start, end, _)| Highlight {
            start,
            end,
            part: None,
            repeated: true,
        })
        .collect()
}

/// Turns tagged words into highlights: a noun, verb, adjective or adverb
/// is repeated when the paragraph has another with the same lemma.
pub fn mark(t: &Text, words: Vec<Word>) -> Vec<Highlight> {
    let words: Vec<Word> = words
        .into_iter()
        .filter(|w| w.start < w.end && w.end <= t.chars.len() && !t.guarded(w.start, w.end))
        .collect();
    let repeatable = |w: &Word| {
        matches!(
            w.part,
            Some(Part::Noun | Part::Verb | Part::Adjective | Part::Adverb)
        ) && w.lemma.chars().count() > 2
            && !COMMON.contains(&w.lemma.as_str())
    };
    let mut uses: HashMap<&str, usize> = HashMap::new();
    for w in words.iter().filter(|w| repeatable(w)) {
        *uses.entry(w.lemma.as_str()).or_default() += 1;
    }
    words
        .iter()
        .map(|w| Highlight {
            start: w.start,
            end: w.end,
            part: w.part,
            repeated: repeatable(w) && uses[w.lemma.as_str()] > 1,
        })
        .filter(|h| h.part.is_some() || h.repeated)
        .collect()
}

/// The paragraph's words with their parts of speech and lemmas, from
/// NLTagger. `english` pins the language, which a short paragraph can
/// leave the tagger unsure of.
#[cfg(target_os = "macos")]
pub fn tag(text: &str, english: bool) -> Vec<Word> {
    use objc2::rc::{autoreleasepool, Retained};
    use objc2::AnyThread;
    use objc2_foundation::{NSArray, NSRange, NSString};
    use objc2_natural_language::{
        NLLanguageEnglish, NLTagSchemeLemma, NLTagSchemeLexicalClass, NLTagger, NLTaggerOptions,
        NLTokenUnit,
    };

    thread_local! {
        // Making a tagger loads its model; each Tokio worker keeps one.
        static TAGGER: Option<Retained<NLTagger>> = unsafe {
            NLTagSchemeLexicalClass.zip(NLTagSchemeLemma).map(|(class, lemma)| {
                let schemes = NSArray::from_slice(&[class, lemma]);
                NLTagger::initWithTagSchemes(NLTagger::alloc(), &schemes)
            })
        };
    }

    // NSString counts UTF-16 units; the frontend counts chars.
    let mut u16_to_char = Vec::with_capacity(text.len() + 1);
    for (i, c) in text.chars().enumerate() {
        u16_to_char.extend(std::iter::repeat_n(i, c.len_utf16()));
    }
    u16_to_char.push(text.chars().count());
    let len = u16_to_char.len() - 1;

    TAGGER.with(|tagger| {
        let Some(tagger) = tagger else {
            return Vec::new();
        };
        autoreleasepool(|_| unsafe {
            let s = NSString::from_str(text);
            tagger.setString(Some(&s));
            let all = NSRange::new(0, len);
            if english {
                if let Some(en) = NLLanguageEnglish {
                    tagger.setLanguage_range(en, all);
                }
            }
            let options = NLTaggerOptions::OmitWhitespace
                | NLTaggerOptions::OmitPunctuation
                | NLTaggerOptions::OmitOther;
            let mut ranges = None;
            let classes = tagger.tagsInRange_unit_scheme_options_tokenRanges(
                all,
                NLTokenUnit::Word,
                NLTagSchemeLexicalClass.unwrap(),
                options,
                Some(&mut ranges),
            );
            let lemmas = tagger.tagsInRange_unit_scheme_options_tokenRanges(
                all,
                NLTokenUnit::Word,
                NLTagSchemeLemma.unwrap(),
                options,
                None,
            );
            let Some(ranges) = ranges else {
                return Vec::new();
            };
            let mut words = Vec::with_capacity(ranges.count());
            for i in 0..ranges.count() {
                let Some(r) = ranges.objectAtIndex(i).get_range() else {
                    continue;
                };
                let (a, b) = (r.location, r.location + r.length);
                if b > len {
                    continue;
                }
                let (start, end) = (u16_to_char[a], u16_to_char[b]);
                let word: String = text.chars().skip(start).take(end - start).collect();
                let lemma = (i < lemmas.count())
                    .then(|| lemmas.objectAtIndex(i).to_string())
                    .filter(|l| !l.is_empty() && l != "OtherWord")
                    .unwrap_or(word)
                    .to_lowercase();
                let part = match classes.objectAtIndex(i).to_string().as_str() {
                    "Adjective" => Some(Part::Adjective),
                    "Noun" => Some(Part::Noun),
                    "Adverb" => Some(Part::Adverb),
                    "Verb" => Some(Part::Verb),
                    "Conjunction" => Some(Part::Conjunction),
                    _ => None,
                };
                words.push(Word {
                    start,
                    end,
                    part,
                    lemma,
                });
            }
            tagger.setString(None);
            words
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn word(t: &str, text: &str, part: Option<Part>, lemma: &str) -> Word {
        let start = t.find(text).map(|b| t[..b].chars().count()).unwrap();
        Word {
            start,
            end: start + text.chars().count(),
            part,
            lemma: lemma.to_string(),
        }
    }

    #[test]
    fn content_words_with_one_lemma_are_repeated_and_common_ones_are_not() {
        let s = "Runs ran is was `run` fast";
        let words = vec![
            word(s, "Runs", Some(Part::Verb), "run"),
            word(s, "ran", Some(Part::Verb), "run"),
            word(s, "is", Some(Part::Verb), "be"),
            word(s, "was", Some(Part::Verb), "be"),
            // Inline code reaches Rust as placeholders; a stale tag there is dropped.
            Word {
                start: 17,
                end: 20,
                part: Some(Part::Noun),
                lemma: "run".into(),
            },
            word(s, "fast", Some(Part::Adverb), "fast"),
        ];
        let t = Text::new("Runs ran is was \u{FFFC}\u{FFFC}\u{FFFC}\u{FFFC}\u{FFFC} fast");
        let got: Vec<(usize, bool)> = mark(&t, words)
            .into_iter()
            .map(|h| (h.start, h.repeated))
            .collect();
        assert_eq!(
            got,
            vec![(0, true), (5, true), (9, false), (12, false), (22, false)]
        );
    }

    #[test]
    fn untagged_words_are_left_out() {
        let s = "the cat and the cat";
        let words = vec![
            word(s, "the", None, "the"),
            word(s, "cat", Some(Part::Noun), "cat"),
        ];
        assert_eq!(
            mark(&Text::new(s), words),
            vec![Highlight {
                start: 4,
                end: 7,
                part: Some(Part::Noun),
                repeated: false
            }]
        );
    }

    #[test]
    fn without_a_tagger_the_same_content_word_twice_is_a_repeat() {
        let s = "The Writer writes, and the writer waits for the reader.";
        let got: Vec<(usize, usize)> = repeats(&Text::new(s), true)
            .into_iter()
            .inspect(|h| assert!(h.repeated && h.part.is_none()))
            .map(|h| (h.start, h.end))
            .collect();
        // Both "writer"s, whatever their case; not "the", "and" or "writes".
        assert_eq!(got, vec![(4, 10), (27, 33)]);
        assert!(repeats(&Text::new("Le chat et le chat dorment."), false).is_empty());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn apples_tagger_reads_parts_of_speech_and_lemmas() {
        let got: Vec<(String, Option<&str>, bool)> = {
            let s = "Café owners quickly painted the red door, and she painted it again.";
            let chars: Vec<char> = s.chars().collect();
            highlight(s)
                .into_iter()
                .map(|h| {
                    (
                        chars[h.start..h.end].iter().collect(),
                        h.part.map(Part::name),
                        h.repeated,
                    )
                })
                .collect()
        };
        let find = |w: &str| got.iter().find(|g| g.0 == w).cloned();
        assert_eq!(find("owners").unwrap().1, Some("noun"));
        assert_eq!(find("quickly").unwrap().1, Some("adverb"));
        assert_eq!(find("red").unwrap().1, Some("adjective"));
        assert_eq!(find("and").unwrap().1, Some("conjunction"));
        let painted: Vec<_> = got.iter().filter(|g| g.0 == "painted").collect();
        assert_eq!(painted.len(), 2);
        assert!(painted.iter().all(|g| g.1 == Some("verb") && g.2));
        assert!(!find("door").unwrap().2);
    }
}
