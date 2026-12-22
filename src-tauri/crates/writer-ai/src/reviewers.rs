//! The five reviewers (section 8): each is a Markdown file in `prompts/`,
//! compiled in, with a fixed `key: value` header. This module parses them
//! and builds a reviewer turn: system prompt, user message and the
//! `submit_review` tool that ends it.

use std::collections::BTreeMap;
use std::sync::{Arc, LazyLock, Mutex};

use serde::Deserialize;
use serde_json::{json, Value};

use crate::anchors::{anchor, Anchored};
use crate::providers::{ToolFuture, TurnTool};
use crate::sentences::Sentence;
use crate::web::SourceBook;
use crate::{ReviewContext, Source};

pub const PREAMBLE: &str = include_str!("../prompts/preamble.md");

const FILES: [&str; 5] = [
    include_str!("../prompts/claims.md"),
    include_str!("../prompts/sources.md"),
    include_str!("../prompts/citations.md"),
    include_str!("../prompts/counterpoints.md"),
    include_str!("../prompts/reasoning.md"),
];

#[derive(Clone, Debug, PartialEq)]
pub enum Scope {
    Sentence,
    Paragraph,
    /// Runs on another reviewer's cards (`sources` follows `claims`).
    Follows(String),
}

#[derive(Clone, Debug)]
pub struct Reviewer {
    pub id: String,
    pub name: String,
    pub scope: Scope,
    pub triggers: Vec<String>,
    pub tools: Vec<String>,
    pub max_comments: usize,
    pub min_confidence: f64,
    pub min_words: usize,
    pub instructions: String,
}

fn list(value: &str) -> Vec<String> {
    value
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect()
}

/// Parses one prompt file. Panics on a malformed header: the files are
/// compiled in, and a test parses every one.
pub fn parse(file: &str) -> Reviewer {
    let rest = file.strip_prefix("---\n").expect("prompt starts with ---");
    let (header, body) = rest
        .split_once("\n---\n")
        .expect("prompt header ends with ---");
    let fields: BTreeMap<&str, &str> = header
        .lines()
        .filter_map(|l| l.split_once(':'))
        .map(|(k, v)| (k.trim(), v.trim()))
        .collect();
    let field = |k: &str| *fields.get(k).unwrap_or_else(|| panic!("prompt lacks {k}"));
    let scope = match field("scope") {
        "sentence" => Scope::Sentence,
        "paragraph" => Scope::Paragraph,
        other => Scope::Follows(
            other
                .strip_prefix("follows ")
                .unwrap_or_else(|| panic!("unknown scope {other}"))
                .to_string(),
        ),
    };
    Reviewer {
        id: field("id").to_string(),
        name: field("name").to_string(),
        scope,
        triggers: list(field("triggers")),
        tools: list(field("tools")),
        max_comments: field("max_comments").parse().expect("max_comments"),
        min_confidence: field("min_confidence").parse().expect("min_confidence"),
        min_words: field("min_words").parse().expect("min_words"),
        instructions: body.trim().to_string(),
    }
}

static ALL: LazyLock<Vec<Arc<Reviewer>>> =
    LazyLock::new(|| FILES.iter().map(|f| Arc::new(parse(f))).collect());

pub fn all() -> &'static [Arc<Reviewer>] {
    &ALL
}

pub fn get(id: &str) -> Option<Arc<Reviewer>> {
    ALL.iter().find(|r| r.id == id).cloned()
}

/// Each reviewer's `min_confidence`, before learned preferences.
pub fn base_confidences() -> BTreeMap<String, f64> {
    ALL.iter()
        .map(|r| (r.id.clone(), r.min_confidence))
        .collect()
}

/// The system prompt: the shared preamble, the reviewer's instructions,
/// selected memory and the writer's standing preferences.
pub fn system(reviewer: &Reviewer, memory: &str, preferences: &str) -> String {
    let mut out = format!(
        "{}\n\n# Your task: {}\n\n{}",
        PREAMBLE.trim(),
        reviewer.name,
        reviewer.instructions
    );
    if !memory.trim().is_empty() {
        out.push_str("\n\n# What the writer has told you to keep in mind\n\n");
        out.push_str(memory.trim());
    }
    if !preferences.trim().is_empty() {
        out.push_str("\n\n# The writer's preferences, learned from their decisions\n\n");
        out.push_str(preferences.trim());
    }
    out.push_str("\n\nWhen you are done, call submit_review exactly once, with an empty `comments` list if nothing deserves a comment. Then reply with the single word: done.");
    out
}

/// The document context, marked read-only, as the user message opens.
pub fn context_text(context: &ReviewContext) -> String {
    let mut out = String::new();
    if !context.title.trim().is_empty() {
        out.push_str(&format!("Document: {}\n", context.title.trim()));
    }
    if !context.heading_path.is_empty() {
        out.push_str(&format!("Section: {}\n", context.heading_path.join(" › ")));
    }
    for (label, blocks) in [("before", &context.before), ("after", &context.after)] {
        for b in blocks.iter().filter(|b| !b.trim().is_empty()) {
            out.push_str(&format!(
                "\n[read-only, {label} the passage]\n{}\n",
                b.trim()
            ));
        }
    }
    out
}

/// The user message: context, then the block with its sentences labelled.
/// `under_review` lists the sentences comments may name.
pub fn user_message(
    context: &ReviewContext,
    sentences: &[Sentence],
    under_review: &[Sentence],
    extra: &str,
) -> String {
    let mut out = context_text(context);
    out.push_str("\n[the passage]\n");
    for s in sentences {
        out.push_str(&format!("[#{}] {}\n", s.label, s.text));
    }
    if under_review.len() < sentences.len() {
        let labels: Vec<&str> = under_review.iter().map(|s| s.label.as_str()).collect();
        out.push_str(&format!(
            "\nReview only these sentences; the others are context: {}.\n",
            labels.join(", ")
        ));
    }
    if !extra.trim().is_empty() {
        out.push('\n');
        out.push_str(extra.trim());
        out.push('\n');
    }
    out
}

// submit_review --------------------------------------------------------------

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct Submission {
    comments: Vec<Comment>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct Comment {
    sentence: String,
    quote: String,
    kind: String,
    comment: String,
    confidence: f64,
    #[serde(default)]
    sources: Vec<Source>,
}

/// A comment that passed anchoring.
#[derive(Clone, Debug, PartialEq)]
pub struct Accepted {
    pub anchored: Anchored,
    pub kind: String,
    pub comment: String,
    pub confidence: f64,
    pub sources: Vec<Source>,
}

#[derive(Default)]
struct Collected {
    calls: usize,
    accepted: Vec<Accepted>,
}

/// The tool every reviewer ends with. It checks each comment's anchoring;
/// the first call with a bad comment gets an error back to correct once,
/// after which bad comments are dropped.
pub struct SubmitReview {
    block_text: String,
    sentences: Vec<Sentence>,
    /// The sources this turn saw, for reviewers with web tools. Comments
    /// keep only sources found here whose excerpt the source showed;
    /// without it, comments carry no sources.
    seen: Option<Arc<Mutex<SourceBook>>>,
    state: Mutex<Collected>,
}

impl SubmitReview {
    pub fn new(
        block_text: &str,
        under_review: &[Sentence],
        seen: Option<Arc<Mutex<SourceBook>>>,
    ) -> Arc<Self> {
        Arc::new(SubmitReview {
            block_text: block_text.to_string(),
            sentences: under_review.to_vec(),
            seen,
            state: Mutex::new(Collected::default()),
        })
    }

    /// The sources the turn really saw, with their excerpts in what they showed.
    fn checked(&self, sources: Vec<Source>) -> Vec<Source> {
        let Some(book) = &self.seen else {
            return Vec::new();
        };
        let book = book.lock().unwrap();
        sources
            .into_iter()
            .filter_map(|s| {
                let seen = book.by_url(&s.url)?;
                crate::grounding::has_quote(&seen.text, &s.excerpt).then(|| Source {
                    title: if s.title.trim().is_empty() {
                        seen.title.clone()
                    } else {
                        s.title
                    },
                    ..s
                })
            })
            .collect()
    }

    /// Whether the model called the tool at all.
    #[cfg(test)]
    pub fn called(&self) -> bool {
        self.state.lock().unwrap().calls > 0
    }

    pub fn accepted(&self) -> Vec<Accepted> {
        self.state.lock().unwrap().accepted.clone()
    }

    /// The tool call, synchronously; returns the tool's reply.
    pub fn submit(&self, args: Value) -> Result<Value, String> {
        let submission: Submission = serde_json::from_value(args).map_err(|e| {
            format!("Invalid submit_review arguments: {e}. Call submit_review again with {{\"comments\": [...]}}.")
        })?;
        let mut state = self.state.lock().unwrap();
        state.calls += 1;
        let mut problems = Vec::new();
        for (i, c) in submission.comments.into_iter().enumerate() {
            let confidence = c.confidence.clamp(0.0, 1.0);
            match anchor(&self.block_text, &self.sentences, &c.sentence, &c.quote) {
                Ok(anchored) => {
                    if !state
                        .accepted
                        .iter()
                        .any(|a| a.anchored == anchored && a.kind == c.kind)
                    {
                        state.accepted.push(Accepted {
                            anchored,
                            kind: c.kind.trim().to_string(),
                            comment: c.comment.trim().to_string(),
                            confidence,
                            sources: self.checked(c.sources),
                        });
                    }
                }
                Err(e) => problems.push(format!("comment {}: {e}", i + 1)),
            }
        }
        if problems.is_empty() || state.calls > 1 {
            Ok(json!("Review received. Reply with the single word: done."))
        } else {
            Err(format!(
                "Some comments were not accepted. {} Call submit_review again with only the corrected comments; the others are kept.",
                problems.join(" ")
            ))
        }
    }
}

impl TurnTool for SubmitReview {
    fn name(&self) -> &str {
        "submit_review"
    }

    fn description(&self) -> &str {
        "Submit this review's comments. Call exactly once; an empty list is the usual answer."
    }

    fn parameters(&self) -> Value {
        let mut schema = json!({
            "type": "object",
            "additionalProperties": false,
            "required": ["comments"],
            "properties": {
                "comments": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "additionalProperties": false,
                        "required": ["sentence", "quote", "kind", "comment", "confidence"],
                        "properties": {
                            "sentence": { "type": "string", "description": "The sentence's label, like k3f9.2" },
                            "quote": { "type": "string", "description": "Words copied exactly from that sentence, occurring once in it" },
                            "kind": { "type": "string" },
                            "comment": { "type": "string" },
                            "confidence": { "type": "number", "minimum": 0, "maximum": 1 }
                        }
                    }
                }
            }
        });
        // Only a reviewer that can search or read is offered sources.
        if self.seen.is_some() {
            schema["properties"]["comments"]["items"]["properties"]["sources"] =
                json!({ "type": "array", "items": source_schema() });
        }
        schema
    }

    fn call(&self, args: Value) -> ToolFuture<'_> {
        let reply = self.submit(args);
        Box::pin(async move { reply })
    }
}

pub fn source_schema() -> Value {
    json!({
        "type": "object",
        "additionalProperties": false,
        "required": ["url", "title", "excerpt", "stance"],
        "properties": {
            "url": { "type": "string" },
            "title": { "type": "string" },
            "excerpt": { "type": "string", "description": "Words copied from what the source showed" },
            "stance": { "type": "string", "enum": ["supports", "contradicts"] }
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sentences::sentences;

    #[test]
    fn every_prompt_parses() {
        let ids: Vec<&str> = all().iter().map(|r| r.id.as_str()).collect();
        assert_eq!(
            ids,
            [
                "claims",
                "sources",
                "citations",
                "counterpoints",
                "reasoning"
            ]
        );
        let claims = get("claims").unwrap();
        assert_eq!(claims.scope, Scope::Sentence);
        assert_eq!(claims.max_comments, 2);
        assert!(claims.tools.is_empty());
        assert_eq!(
            get("sources").unwrap().scope,
            Scope::Follows("claims".into())
        );
        assert_eq!(get("counterpoints").unwrap().min_words, 60);
        assert_eq!(
            get("citations").unwrap().tools,
            ["fetch_page", "check_quote"]
        );
    }

    const TEXT: &str = "I moved in 2021. Remote workers are three times more likely to burn out.";

    #[test]
    fn a_bad_comment_gets_one_chance_to_be_corrected() {
        let s = sentences("k3f9", TEXT);
        let tool = SubmitReview::new(TEXT, &s, None);
        let first = tool.submit(json!({ "comments": [
            { "sentence": "k3f9.2", "quote": "three times more likely", "kind": "statistic", "comment": "Source?", "confidence": 0.8 },
            { "sentence": "Remote workers are three times more likely to burn out.", "quote": "#k3f9.2", "kind": "statistic", "comment": "Hmm", "confidence": 0.7 }
        ]}));
        assert!(first.unwrap_err().contains("comment 2"));
        assert_eq!(tool.accepted().len(), 1);
        // The second attempt is accepted whatever it holds; bad comments drop.
        let second = tool.submit(json!({ "comments": [
            { "sentence": "k3f9.2", "quote": "nonsense", "kind": "statistic", "comment": "x", "confidence": 0.7 }
        ]}));
        assert!(second.is_ok());
        assert_eq!(tool.accepted().len(), 1);
        assert_eq!(tool.accepted()[0].anchored.quote, "three times more likely");
    }

    #[test]
    fn comments_keep_only_sources_the_turn_saw() {
        let s = sentences("k3f9", TEXT);
        let comment = |url: &str, excerpt: &str| {
            json!({ "comments": [{ "sentence": "k3f9.2", "quote": "three times more likely", "kind": "statistic",
                "comment": "Source?", "confidence": 0.9,
                "sources": [{ "url": url, "title": "", "excerpt": excerpt, "stance": "contradicts" }] }] })
        };
        // A reviewer without web tools: sources are neither offered nor kept.
        let tool = SubmitReview::new(TEXT, &s, None);
        assert!(tool.parameters().to_string().find("sources").is_none());
        tool.submit(comment("https://example.com/research", "made up"))
            .unwrap();
        assert!(tool.accepted()[0].sources.is_empty());
        // With a source book: a seen source whose excerpt it showed stays.
        let book = Arc::new(Mutex::new(SourceBook::default()));
        book.lock().unwrap().note(
            "https://a.org/study",
            "Study",
            "Burnout was 38% for remote staff.",
            "read",
        );
        for (url, excerpt, kept) in [
            ("https://a.org/study", "38% for remote staff", true),
            ("https://a.org/study", "three times", false),
            ("https://b.org", "38% for remote staff", false),
        ] {
            let tool = SubmitReview::new(TEXT, &s, Some(book.clone()));
            tool.submit(comment(url, excerpt)).unwrap();
            let sources = &tool.accepted()[0].sources;
            assert_eq!(sources.len(), usize::from(kept), "{url} {excerpt}");
            if kept {
                assert_eq!(sources[0].title, "Study");
            }
        }
    }

    #[test]
    fn unknown_fields_are_refused() {
        let s = sentences("k3f9", TEXT);
        let tool = SubmitReview::new(TEXT, &s, None);
        assert!(tool.submit(json!({ "comments": [], "extra": 1 })).is_err());
        assert!(!tool.called());
        assert!(tool.submit(json!({ "comments": [] })).is_ok());
        assert!(tool.called());
    }

    #[test]
    fn the_user_message_labels_sentences_and_marks_context_read_only() {
        let s = sentences("k3f9", TEXT);
        let ctx = ReviewContext {
            title: "Essay".into(),
            heading_path: vec!["Work".into()],
            before: vec!["Earlier paragraph.".into()],
            after: vec![],
        };
        let m = user_message(&ctx, &s, &s[1..], "");
        assert!(m.contains("[read-only, before the passage]\nEarlier paragraph."));
        assert!(m.contains("[#k3f9.2] Remote workers"));
        assert!(m.contains("Review only these sentences; the others are context: k3f9.2."));
    }
}
