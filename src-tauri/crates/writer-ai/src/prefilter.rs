//! Deterministic triggers (section 8): a reviewer whose triggers don't match
//! a passage is skipped without a model call.

use regex::Regex;
use std::sync::LazyLock;

fn re(pattern: &str) -> Regex {
    Regex::new(pattern).unwrap()
}

static NUMBER: LazyLock<Regex> = LazyLock::new(|| {
    re(
        r"(?i)\d|\b(dozens?|hundreds?|thousands?|millions?|billions?|twice|double|triple|half|quarter)\b",
    )
});
static PERCENT: LazyLock<Regex> =
    LazyLock::new(|| re(r"(?i)\d\s?%|\bper ?cent\b|\bpercentage\b|\bproportion\b"));
static STATISTIC: LazyLock<Regex> = LazyLock::new(|| {
    re(
        r"(?i)\b(stud(y|ies)|research(ers)?|surveys?|data|statistics?|evidence|experts?|scientists?|reports?|according to|on average|the majority|likely|rates?|polls?)\b|\bshows? that\b",
    )
});
static QUOTATION: LazyLock<Regex> = LazyLock::new(|| re(r#""[^"]{3,}"|“[^”]{3,}”"#));
static CAUSAL: LazyLock<Regex> = LazyLock::new(|| {
    re(
        r"(?i)\b(because|due to|leads? to|led to|causes?|caused|results? in|resulted in|as a result|consequently|thanks to|drives?|fuels?)\b",
    )
});
static GENERAL: LazyLock<Regex> = LazyLock::new(|| {
    re(
        r"(?i)\b(always|never|everyone|everybody|no one|nobody|all|none|every|nothing|everything|most people|people are|nobody)\b",
    )
});
static SUPERLATIVE: LazyLock<Regex> = LazyLock::new(|| {
    re(
        r"(?i)\b(best|worst|most|least|greatest|largest|biggest|smallest|highest|lowest|fastest|oldest|newest|first|only|unprecedented|ever)\b",
    )
});
static LINK: LazyLock<Regex> = LazyLock::new(|| re(r"\]\([^)\s]+\)|https?://|<https?:"));
static FOOTNOTE: LazyLock<Regex> = LazyLock::new(|| re(r"\[\^[^\]]+\]"));
static CITATION: LazyLock<Regex> = LazyLock::new(|| {
    re(
        r"\[\d+(?:[,–-]\s?\d+)*\]|\([A-Z][\p{L}'-]+(?: et al\.?| and [A-Z][\p{L}'-]+)?,? \d{4}[a-z]?\)",
    )
});
static ARGUMENT: LazyLock<Regex> = LazyLock::new(|| {
    re(
        r"(?i)\b(should|must|ought|therefore|clearly|obviously|undeniably|I argue|we need to|it is time)\b",
    )
});
static REASONING: LazyLock<Regex> = LazyLock::new(|| {
    re(
        r"(?i)\b(therefore|so|because|proves?|proved|means|hence|thus|it follows|which is why|since)\b",
    )
});

/// Whether `trigger` matches a passage. Markdown is used for links,
/// footnotes and citations; plain text for the rest.
fn one(trigger: &str, text: &str, markdown: &str) -> bool {
    match trigger {
        "number" => NUMBER.is_match(text),
        "percent" => PERCENT.is_match(text),
        "statistic-word" => STATISTIC.is_match(text),
        "quotation" => QUOTATION.is_match(text),
        "long-quotation" => QUOTATION
            .find_iter(text)
            .any(|m| m.as_str().split_whitespace().count() >= 8),
        "causal" => CAUSAL.is_match(text),
        "generalization" => GENERAL.is_match(text),
        "superlative" => SUPERLATIVE.is_match(text),
        "link" => LINK.is_match(markdown),
        "footnote" => FOOTNOTE.is_match(markdown),
        "bracketed-citation" => CITATION.is_match(markdown),
        "argumentative" => ARGUMENT.is_match(text),
        "reasoning" => REASONING.is_match(text),
        // An unknown trigger never matches, so a typo can't make a reviewer
        // run on everything.
        _ => false,
    }
}

/// Whether a reviewer with these triggers runs on a passage: any trigger
/// matches (or there are none) and the passage has at least `min_words`.
pub fn matches(triggers: &[String], min_words: usize, text: &str, markdown: &str) -> bool {
    text.split_whitespace().count() >= min_words
        && (triggers.is_empty() || triggers.iter().any(|t| one(t, text, markdown)))
}

/// The triggers that match a passage, named in the activity log.
pub fn matching<'a>(triggers: &'a [String], text: &str, markdown: &str) -> Vec<&'a str> {
    triggers
        .iter()
        .filter(|t| one(t, text, markdown))
        .map(String::as_str)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn t(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn claims_triggers_fire_on_claims_and_stay_quiet_on_plain_narrative() {
        let claims = t(&[
            "number",
            "percent",
            "statistic-word",
            "quotation",
            "causal",
            "generalization",
            "superlative",
        ]);
        for yes in [
            "Remote workers are three times more likely to burn out.",
            "Sales rose 12% last year.",
            "Studies show that coffee helps.",
            "Everyone knows the answer.",
            "It is the largest lake in Europe.",
            "Rents rose because of tourism.",
        ] {
            assert!(matches(&claims, 0, yes, yes), "{yes}");
        }
        for no in [
            "I walked to the shop and bought bread.",
            "She smiled at him across the room.",
        ] {
            assert!(!matches(&claims, 0, no, no), "{no}");
        }
    }

    #[test]
    fn citation_triggers_read_the_markdown() {
        let cites = t(&["link", "footnote", "bracketed-citation", "long-quotation"]);
        assert!(matches(
            &cites,
            0,
            "As the report says.",
            "As [the report](https://x.org/r) says."
        ));
        assert!(matches(&cites, 0, "As shown.", "As shown.[^1]"));
        assert!(matches(
            &cites,
            0,
            "As shown (Smith, 2020).",
            "As shown (Smith, 2020)."
        ));
        assert!(matches(&cites, 0, "As shown [3].", "As shown [3]."));
        assert!(!matches(
            &cites,
            0,
            "He said \"no\" twice.",
            "He said \"no\" twice."
        ));
        let long = "He said \"we will never again let the river decide where we live\" then left.";
        assert!(matches(&cites, 0, long, long));
    }

    #[test]
    fn paragraph_reviewers_need_enough_words() {
        let arg = t(&["argumentative"]);
        let short = "We should act now.";
        assert!(!matches(&arg, 60, short, short));
        let long = format!("{} We should act now.", "word ".repeat(60));
        assert!(matches(&arg, 60, &long, &long));
        assert!(!matches(&t(&["no-such-trigger"]), 0, short, short));
    }
}
