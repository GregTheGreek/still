// Adapted from Textus (https://github.com/CatVinci-Studio/Textus), src-tauri/crates/ai/src/rules/text.rs, commit e25b701.
// Copyright (c) 2026 CatVinci Studio and the Textus contributors. MIT License; see THIRD_PARTY_NOTICES.md.

//! The text a rule looks at: one paragraph of plain text with char offsets,
//! and a mask of spans no rule may touch (URLs, e-mail addresses, paths,
//! inline code and maths, and their placeholders).

use regex::Regex;
use std::sync::LazyLock;

/// Stands in for an inline code span inside a paragraph's text, so rules
/// see a boundary there and never its contents.
pub const PLACEHOLDER: char = '\u{FFFC}';

/// Chinese or Japanese letters, which don't space their words.
fn is_cjk(c: char) -> bool {
    matches!(c,
        '\u{4E00}'..='\u{9FFF}'
        | '\u{3400}'..='\u{4DBF}'
        | '\u{F900}'..='\u{FAFF}'
        | '\u{3041}'..='\u{30FF}')
}

/// A letter or digit of a script that spaces its words: what "a word"
/// means to the word rules.
pub fn is_word_char(c: char) -> bool {
    (c.is_alphanumeric() && !is_cjk(c)) || c == '_'
}

pub fn is_latin_letter(c: char) -> bool {
    c.is_ascii_alphabetic()
        || matches!(c, '\u{00C0}'..='\u{00D6}' | '\u{00D8}'..='\u{00F6}' | '\u{00F8}'..='\u{024F}')
}

static URL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)\b(?:https?|ftp|file|mailto)://[^\s<>"'“”‘’()\[\]{}]+|\bwww\.[a-z0-9-]+\.[^\s<>"'“”()\[\]{}]+"#)
        .unwrap()
});
static EMAIL: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[A-Za-z0-9_.+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+").unwrap());
static CODE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"`[^`\n]+`").unwrap());
/// A path: one with a root (`/`, `~/`, `./`), several separators, or a file
/// name with an extension, so "and/or" and "he/she" stay words.
static PATH: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?:~/|\.{1,2}/|/)[A-Za-z0-9_.@~+-]+(?:/[A-Za-z0-9_.@~+-]*)*|[A-Za-z0-9_.@~+-]+(?:/[A-Za-z0-9_@~+-]+){2,}/?[A-Za-z0-9_.@~+-]*|[A-Za-z0-9_@~+-]+(?:/[A-Za-z0-9_@~+-]+)*/[A-Za-z0-9_@~+-]+\.[A-Za-z0-9]{1,8}\b")
        .unwrap()
});
static MATH: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\$[^\s$\d][^$\n]*?\$").unwrap());

/// One paragraph of plain text as the rules see it.
pub struct Text {
    pub s: String,
    pub chars: Vec<char>,
    /// Byte offset in `s` -> char index (one entry per byte, plus the end).
    b2c: Vec<usize>,
    pub protected: Vec<bool>,
}

impl Text {
    pub fn new(s: &str) -> Text {
        let chars: Vec<char> = s.chars().collect();
        let mut b2c = vec![0; s.len() + 1];
        for (ci, (bi, ch)) in s.char_indices().enumerate() {
            for slot in b2c.iter_mut().skip(bi).take(ch.len_utf8()) {
                *slot = ci;
            }
        }
        b2c[s.len()] = chars.len();
        let mut t = Text {
            s: s.to_string(),
            protected: vec![false; chars.len()],
            chars,
            b2c,
        };
        for re in [&*URL, &*EMAIL, &*CODE, &*PATH, &*MATH] {
            // A root slash starts a path only at the start of a token: the
            // "/or" of "and/or" is not a path.
            let ranges: Vec<(usize, usize)> = t
                .find(re)
                .filter(|&(a, _)| {
                    !(t.chars[a] == '/' && t.before(a).is_some_and(|c| c.is_alphanumeric()))
                })
                .collect();
            for (a, mut b) in ranges {
                // A sentence's own full stop or comma after a URL isn't part of it.
                while b > a && matches!(t.chars[b - 1], '.' | ',' | ';' | ':' | '!' | '?' | ')') {
                    b -= 1;
                }
                t.protect(a, b);
            }
        }
        for i in 0..t.chars.len() {
            if t.chars[i] == PLACEHOLDER {
                t.protected[i] = true;
            }
        }
        t
    }

    pub(crate) fn len(&self) -> usize {
        self.chars.len()
    }

    fn protect(&mut self, a: usize, b: usize) {
        for p in &mut self.protected[a..b] {
            *p = true;
        }
    }

    /// Char ranges of every match of `re`.
    pub fn find<'a>(&'a self, re: &'a Regex) -> impl Iterator<Item = (usize, usize)> + 'a {
        re.find_iter(&self.s)
            .map(|m| (self.b2c[m.start()], self.b2c[m.end()]))
    }

    pub fn at(&self, i: usize) -> Option<char> {
        self.chars.get(i).copied()
    }

    /// The char before index `i`, if any.
    pub fn before(&self, i: usize) -> Option<char> {
        i.checked_sub(1).map(|j| self.chars[j])
    }

    pub fn slice(&self, a: usize, b: usize) -> String {
        self.chars[a..b].iter().collect()
    }

    /// Whether any char in `a..b` is protected.
    pub fn guarded(&self, a: usize, b: usize) -> bool {
        self.protected[a.min(self.len())..b.min(self.len())]
            .iter()
            .any(|&p| p)
    }

    /// Whether `a..b` sits inside a quotation: an opening quote before it on
    /// the same line with no closing one in between, and a closing one after.
    pub fn in_quotes(&self, a: usize, b: usize) -> bool {
        const PAIRS: [(char, char); 3] = [('“', '”'), ('‘', '’'), ('«', '»')];
        for (open, close) in PAIRS {
            let opened = self.chars[..a]
                .iter()
                .rposition(|&c| c == open || c == '\n')
                .is_some_and(|i| self.chars[i] == open && !self.chars[i + 1..a].contains(&close));
            if opened && self.chars[b.min(self.len())..].contains(&close) {
                return true;
            }
        }
        let straight = self.chars[..a].iter().filter(|&&c| c == '"').count();
        straight % 2 == 1 && self.chars[b.min(self.len())..].contains(&'"')
    }

    /// The word (letters, digits, apostrophes inside) that starts at `a`.
    pub fn word_at(&self, a: usize) -> (usize, usize) {
        let mut b = a;
        while b < self.len()
            && (is_word_char(self.chars[b])
                || (matches!(self.chars[b], '\'' | '’')
                    && b + 1 < self.len()
                    && is_word_char(self.chars[b + 1])
                    && b > a))
        {
            b += 1;
        }
        (a, b)
    }

    /// Words as (start, end) char ranges.
    pub fn words(&self) -> Vec<(usize, usize)> {
        let mut out = Vec::new();
        let mut i = 0;
        while i < self.len() {
            if is_word_char(self.chars[i]) && !self.before(i).is_some_and(is_word_char) {
                let (a, b) = self.word_at(i);
                out.push((a, b));
                i = b.max(i + 1);
            } else {
                i += 1;
            }
        }
        out
    }

    /// Neighbouring words with only spaces between them: where a doubled
    /// word is looked for.
    pub fn spaced_word_pairs(&self) -> Vec<((usize, usize), (usize, usize))> {
        self.words()
            .windows(2)
            .map(|pair| (pair[0], pair[1]))
            .filter(|&((_, b1), (a2, _))| a2 != b1 && self.chars[b1..a2].iter().all(|&c| c == ' '))
            .collect()
    }
}

/// Every occurrence of `word` in `t` as a whole word (no word character on
/// either side), ignoring case.
pub fn find_phrase(t: &Text, word: &str) -> Vec<(usize, usize)> {
    let w: Vec<char> = word.chars().collect();
    let n = w.len();
    let mut out = Vec::new();
    if n == 0 || n > t.len() {
        return out;
    }
    let eq = |a: char, b: char| a.to_lowercase().eq(b.to_lowercase());
    let boundary_left = w.first().is_some_and(|&c| is_word_char(c));
    let boundary_right = w.last().is_some_and(|&c| is_word_char(c));
    for i in 0..=t.len() - n {
        if (0..n).all(|k| eq(t.chars[i + k], w[k]))
            && !(boundary_left && t.before(i).is_some_and(is_word_char))
            && !(boundary_right && t.at(i + n).is_some_and(is_word_char))
        {
            out.push((i, i + n));
        }
    }
    out
}

/// `replacement` cased like `original`: Capitalised or ALL CAPS.
pub fn match_case(original: &str, replacement: &str) -> String {
    let letters: Vec<char> = original.chars().filter(|c| c.is_alphabetic()).collect();
    if letters.len() > 1 && letters.iter().all(|c| c.is_uppercase()) {
        return replacement.to_uppercase();
    }
    if letters.first().is_some_and(|c| c.is_uppercase()) {
        let mut cs = replacement.chars();
        return match cs.next() {
            Some(f) => f.to_uppercase().chain(cs).collect(),
            None => String::new(),
        };
    }
    replacement.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn urls_paths_code_and_math_are_protected() {
        let t = Text::new("See https://a.com/x, then `a b` and src/main.rs with $x,y$ and a@b.cn.");
        let prot = |needle: &str| {
            let (a, b) = find_phrase(&t, needle)[0];
            (a..b).all(|i| t.protected[i])
        };
        assert!(prot("https://a.com/x"));
        assert!(prot("`a b`"));
        assert!(prot("src/main.rs"));
        assert!(prot("$x,y$"));
        assert!(prot("a@b.cn"));
        assert!(!prot("then"));
        // Words with a slash and currency are not paths or maths.
        let t = Text::new("and/or he/she costs $5 and $10");
        assert!(!t.protected.iter().any(|&p| p));
    }

    #[test]
    fn quotes_and_case() {
        let t = Text::new("He said “the the end” and left.");
        let (a, b) = find_phrase(&t, "the the")[0];
        assert!(t.in_quotes(a, b));
        assert!(!t.in_quotes(0, 2));
        assert_eq!(match_case("In order to", "to"), "To");
        assert_eq!(match_case("PRIOR TO", "before"), "BEFORE");
    }
}
