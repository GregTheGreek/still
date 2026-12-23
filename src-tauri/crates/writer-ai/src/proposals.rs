//! On-demand edits (section 12). A request goes to the on-demand model with
//! the blocks it touches; the model answers with one `propose_edit` call
//! naming blocks by id. Still validates every edit in Rust, as Textus does
//! (`tools/edits.rs`): an unknown block or a `find` that isn't unique goes
//! back to the model to correct. The answer is a `proposal` event, or
//! `proposal_failed` with a reason in plain words.

use std::sync::{Arc, Mutex};

use serde::Deserialize;
use serde_json::{json, Value};

use crate::providers::{resolve, CancelToken, ToolFuture, TurnTool};
use crate::{AiEvent, BlockText, Ctx, Edit, Proposal, ProposalRequest, ReviewTurn};

const TURN_SECONDS: u64 = 120;

const SYSTEM: &str = "You are an editor working inside a writer's document. The writer asked for one change to the passage below. Change only what the request needs, keep the writer's voice and Markdown, and never add facts, figures or sources the passage doesn't have.

Answer by calling propose_edit once. Name each block by its id. To change part of a block, give `find`: words copied exactly from that block that occur once in it, and `replace`: what they become. To rewrite a whole block, leave `find` out. Text marked read-only is context and can't be changed. Then reply with the single word: done.";

/// What the presets in the AI menu ask for.
fn instruction(preset: &str) -> &str {
    match preset {
        "tighten" => "Tighten this: cut words that add nothing, keep every point.",
        "clarify" => {
            "Make this clearer to a reader new to it, without making it longer than it needs to be."
        }
        "grammar" => "Fix grammar, spelling and punctuation only. Change nothing else.",
        "rephrase" => "Rephrase this, keeping its meaning and roughly its length.",
        other => other,
    }
}

pub fn start(ctx: Arc<Ctx>, req: ProposalRequest) {
    let rt = ctx.rt.clone();
    rt.spawn(async move {
        let event = match run(&ctx, &req).await {
            Ok(proposal) => AiEvent::Proposal {
                doc: req.doc.clone(),
                request_id: req.request_id,
                proposal,
            },
            Err(message) => AiEvent::ProposalFailed {
                doc: req.doc.clone(),
                request_id: req.request_id,
                message,
            },
        };
        ctx.emit(event);
    });
}

async fn run(ctx: &Arc<Ctx>, req: &ProposalRequest) -> Result<Proposal, String> {
    let s = ctx.settings();
    if !s.enabled {
        return Err("AI is off.".into());
    }
    if req.blocks.is_empty() {
        return Err("Select some text first.".into());
    }
    let provider = resolve(&s, &s.on_demand_model).map_err(|e| e.to_string())?;
    let passage: Vec<&str> = req.blocks.iter().map(|b| b.markdown.as_str()).collect();
    let passage = passage.join("\n\n");
    let mut system = SYSTEM.to_string();
    if s.memory.enabled {
        let memory = ctx.memory.select(&req.doc, &passage);
        if !memory.trim().is_empty() {
            system.push_str("\n\n# What the writer has told you to keep in mind\n\n");
            system.push_str(memory.trim());
        }
    }
    let tool = ProposeEdit::new(&req.blocks);
    let turn = ReviewTurn {
        provider,
        model: s.on_demand_model.model.clone(),
        instructions: system,
        prompt: prompt(ctx, req),
        tools: vec![tool.clone() as Arc<dyn TurnTool>],
        timeout_secs: TURN_SECONDS,
    };
    let out = ctx
        .model
        .review(turn, CancelToken::new())
        .await
        .map_err(|e| e.to_string())?;
    match tool.proposal() {
        Some(proposal) => Ok(proposal),
        None if out.final_message.trim().is_empty()
            || out.final_message.trim().eq_ignore_ascii_case("done") =>
        {
            Err("The model didn't propose an edit. Try again, or ask differently.".into())
        }
        None => Err(format!(
            "The model answered without an edit: {}",
            out.final_message.trim()
        )),
    }
}

fn prompt(ctx: &Ctx, req: &ProposalRequest) -> String {
    let mut out = crate::reviewers::context_text(&req.context);
    for b in &req.blocks {
        out.push_str(&format!("\n[block {}]\n{}\n", b.id, b.markdown.trim_end()));
    }
    if let Some(selection) = req.selection.as_deref().filter(|s| !s.trim().is_empty()) {
        out.push_str(&format!(
            "\nThe writer selected only this part; change only it: \"{}\"\n",
            selection.trim()
        ));
    }
    if let Some(id) = &req.feedback_id {
        if let Some(card) = ctx.feedback.all(&req.doc).into_iter().find(|f| &f.id == id) {
            out.push_str(&format!(
                "\nThe edit should address this comment on \"{}\": {}\n",
                card.quote, card.comment
            ));
        }
    }
    out.push_str(&format!(
        "\nThe request: {}\n",
        instruction(req.instruction.trim())
    ));
    out
}

// propose_edit ---------------------------------------------------------------

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct Args {
    edits: Vec<EditArg>,
    #[serde(default)]
    note: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct EditArg {
    block: String,
    #[serde(default)]
    find: Option<String>,
    replace: String,
}

/// The tool a proposal turn ends with. A call with any bad edit keeps
/// nothing and tells the model what to fix; the last good call wins.
pub struct ProposeEdit {
    blocks: Vec<BlockText>,
    kept: Mutex<Option<Proposal>>,
}

impl ProposeEdit {
    pub fn new(blocks: &[BlockText]) -> Arc<ProposeEdit> {
        Arc::new(ProposeEdit {
            blocks: blocks.to_vec(),
            kept: Mutex::new(None),
        })
    }

    pub fn proposal(&self) -> Option<Proposal> {
        self.kept.lock().unwrap().clone()
    }

    pub fn submit(&self, args: Value) -> Result<Value, String> {
        let args: Args = serde_json::from_value(args).map_err(|e| {
            format!("Invalid propose_edit arguments: {e}. Call propose_edit again.")
        })?;
        if args.edits.is_empty() {
            return Err("Give at least one edit.".into());
        }
        // Each block's text as edits apply, in the order the request listed them.
        let mut after: Vec<(String, String, String)> = self
            .blocks
            .iter()
            .map(|b| (b.id.clone(), b.markdown.clone(), b.markdown.clone()))
            .collect();
        let mut problems = Vec::new();
        for (i, e) in args.edits.iter().enumerate() {
            let n = i + 1;
            let Some(slot) = after.iter_mut().find(|(id, _, _)| *id == e.block.trim()) else {
                let ids: Vec<&str> = self.blocks.iter().map(|b| b.id.as_str()).collect();
                problems.push(format!(
                    "edit {n}: no block has id {:?}; the blocks are {}.",
                    e.block,
                    ids.join(", ")
                ));
                continue;
            };
            match e.find.as_deref().filter(|f| !f.is_empty()) {
                None => slot.2 = e.replace.clone(),
                Some(find) => match slot.2.matches(find).count() {
                    1 => slot.2 = slot.2.replacen(find, &e.replace, 1),
                    0 => problems.push(format!("edit {n}: {find:?} isn't in block {}; copy `find` exactly from it.", slot.0)),
                    count => problems.push(format!(
                        "edit {n}: {find:?} occurs {count} times in block {}; quote more words so it occurs once.",
                        slot.0
                    )),
                },
            }
        }
        if !problems.is_empty() {
            return Err(format!(
                "Nothing was kept. {} Call propose_edit again with every edit.",
                problems.join(" ")
            ));
        }
        let edits: Vec<Edit> = after
            .into_iter()
            .filter(|(_, before, after)| before.trim_end() != after.trim_end())
            .map(|(block_id, before, after)| Edit {
                block_id,
                before,
                after: after.trim_end().to_string(),
            })
            .collect();
        if edits.is_empty() {
            return Err(
                "These edits change nothing. Propose a change, or reply that none is needed."
                    .into(),
            );
        }
        if edits.iter().any(|e| e.after.trim().is_empty()) {
            return Err(
                "An edit leaves a block empty; Still only rewrites blocks. Keep some text in each."
                    .into(),
            );
        }
        let note = args
            .note
            .map(|n| n.trim().to_string())
            .filter(|n| !n.is_empty());
        *self.kept.lock().unwrap() = Some(Proposal {
            id: crate::util::new_id("p"),
            edits,
            note,
        });
        Ok(json!("Edit received. Reply with the single word: done."))
    }
}

impl TurnTool for ProposeEdit {
    fn name(&self) -> &str {
        "propose_edit"
    }

    fn description(&self) -> &str {
        "Propose the edit. The writer sees it and accepts or rejects it; the document is unchanged until then."
    }

    fn parameters(&self) -> Value {
        json!({
            "type": "object",
            "additionalProperties": false,
            "required": ["edits"],
            "properties": {
                "edits": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "additionalProperties": false,
                        "required": ["block", "replace"],
                        "properties": {
                            "block": { "type": "string", "description": "The block's id, as in [block k3f9]" },
                            "find": { "type": "string", "description": "Words copied exactly from the block, occurring once in it. Leave out to rewrite the whole block." },
                            "replace": { "type": "string", "description": "What `find` (or the whole block) becomes, in Markdown" }
                        }
                    }
                },
                "note": { "type": "string", "description": "One short line on what changed, for the writer" }
            }
        })
    }

    fn call(&self, args: Value) -> ToolFuture<'_> {
        let reply = self.submit(args);
        Box::pin(async move { reply })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn blocks() -> Vec<BlockText> {
        vec![
            BlockText {
                id: "k3f9".into(),
                markdown: "The cat sat on the mat. The cat slept.".into(),
            },
            BlockText {
                id: "a1b2".into(),
                markdown: "It was *very* warm.".into(),
            },
        ]
    }

    #[test]
    fn edits_apply_in_order_and_keep_whole_blocks() {
        let tool = ProposeEdit::new(&blocks());
        tool.submit(json!({ "edits": [
            { "block": "k3f9", "find": "sat on the mat", "replace": "lay on the rug" },
            { "block": "k3f9", "find": "The cat slept", "replace": "It slept" },
        ], "note": " Tighter. " }))
            .unwrap();
        let p = tool.proposal().unwrap();
        assert_eq!(p.edits.len(), 1, "the untouched block is left out");
        assert_eq!(p.edits[0].before, "The cat sat on the mat. The cat slept.");
        assert_eq!(p.edits[0].after, "The cat lay on the rug. It slept.");
        assert_eq!(p.note.as_deref(), Some("Tighter."));
    }

    #[test]
    fn unknown_ids_and_ambiguous_anchors_go_back_and_keep_nothing() {
        let tool = ProposeEdit::new(&blocks());
        let e = tool
            .submit(json!({ "edits": [
                { "block": "a1b2", "find": "*very* ", "replace": "" },
                { "block": "zzzz", "replace": "x" },
                { "block": "k3f9", "find": "The cat", "replace": "A cat" },
            ]}))
            .unwrap_err();
        assert!(e.contains("no block has id \"zzzz\""), "{e}");
        assert!(e.contains("occurs 2 times"), "{e}");
        assert!(
            tool.proposal().is_none(),
            "a call with a bad edit keeps nothing"
        );
        tool.submit(json!({ "edits": [{ "block": "a1b2", "replace": "It was warm." }] }))
            .unwrap();
        assert_eq!(tool.proposal().unwrap().edits[0].after, "It was warm.");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_request_answers_with_a_proposal_or_says_why_not() {
        use crate::providers::script::{call, done, Scripted};
        use crate::tests::{test_ai, wait_for};
        let model = Scripted::new(|turn| {
            Box::pin(async move {
                assert!(turn.prompt.contains("[block a1b2]\nIt was *very* warm."));
                assert!(turn.prompt.contains("The request: Tighten this"));
                if turn.prompt.contains("only this part") {
                    // Answers in words instead of an edit.
                    return Ok(crate::ReviewOutput {
                        final_message: "It is already tight.".into(),
                        tokens: 5,
                    });
                }
                call(
                    &turn,
                    "propose_edit",
                    json!({ "edits": [{ "block": "a1b2", "find": "*very* ", "replace": "" }] }),
                )
                .await
                .unwrap();
                done()
            })
        });
        let (ai, events) = test_ai(model);
        let req = ProposalRequest {
            doc: "/a.md".into(),
            request_id: 7,
            instruction: "tighten".into(),
            blocks: blocks(),
            selection: None,
            feedback_id: None,
            context: Default::default(),
        };
        ai.propose(req.clone());
        let p = wait_for(&events, |e| match e {
            AiEvent::Proposal {
                request_id: 7,
                proposal,
                ..
            } => Some(proposal.clone()),
            _ => None,
        })
        .await;
        assert_eq!(
            p.edits,
            [Edit {
                block_id: "a1b2".into(),
                before: "It was *very* warm.".into(),
                after: "It was warm.".into()
            }]
        );
        ai.propose(ProposalRequest {
            request_id: 8,
            selection: Some("very".into()),
            ..req
        });
        let message = wait_for(&events, |e| match e {
            AiEvent::ProposalFailed {
                request_id: 8,
                message,
                ..
            } => Some(message.clone()),
            _ => None,
        })
        .await;
        assert!(message.contains("It is already tight."), "{message}");
    }

    #[test]
    fn an_edit_that_changes_nothing_or_empties_a_block_is_refused() {
        let tool = ProposeEdit::new(&blocks());
        assert!(tool
            .submit(json!({ "edits": [{ "block": "a1b2", "find": "warm", "replace": "warm" }] }))
            .is_err());
        assert!(tool
            .submit(json!({ "edits": [{ "block": "a1b2", "replace": "  " }] }))
            .is_err());
        assert!(tool.proposal().is_none());
    }
}
