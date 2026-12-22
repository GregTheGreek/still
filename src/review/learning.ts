// Adapted from Textus (https://github.com/CatVinci-Studio/Textus), src/panels/ai/revision/revision-learning.ts, commit e25b701.
// Copyright (c) 2026 CatVinci Studio and the Textus contributors. MIT License; see THIRD_PARTY_NOTICES.md.

/** Learning from decisions (ARCHITECTURE.md, section 11): a kind turned down
 *  again and again is offered as a requirement. The log comes from Rust's
 *  `preferences/events.jsonl` and holds kinds, never document text. */

import { REVIEWER_NAMES, type DecisionEntry, type ReviewerId, type Threshold } from "../platform/commands";
import { classifyChange, kindKey, parseKindKey, type ChangeKind } from "./change-kind";

/** Turn-downs of one kind in a row, across at least this many documents. */
const REJECTIONS = 3;
const DOCUMENTS = 2;
/** At most one question a day. */
export const LEARNING_COOLDOWN_MS = 24 * 60 * 60 * 1000;

/** The reviewer the log files a proposed edit's change kinds under. */
export const EDIT_REVIEWER = "edit";

export interface Suggestion {
  reviewer: string;
  kind: string;
}

const turnedDown = (d: DecisionEntry["decision"]) => d === "dismiss" || d === "reject";
const welcomed = (d: DecisionEntry["decision"]) => d === "helpful" || d === "accept";
const answered = (d: DecisionEntry["decision"]) => d === "remembered" || d === "later";

/** The kind to ask about now, or null: turned down REJECTIONS times in a row
 *  across DOCUMENTS documents with nothing welcomed in between, not answered
 *  since, never answered "remembered" or "never", and no question in the last day. */
export function suggestion(log: readonly DecisionEntry[], now: number): Suggestion | null {
  const lastAsked = Math.max(-Infinity, ...log.filter((e) => answered(e.decision)).map((e) => e.at));
  if (now - lastAsked < LEARNING_COOLDOWN_MS) return null;
  const runs = new Map<string, { count: number; docs: Set<string>; latest: number }>();
  const ended = new Set<string>();
  const settled = new Set<string>();
  const sorted = [...log].sort((a, b) => a.at - b.at);
  for (let i = sorted.length - 1; i >= 0; i--) {
    const e = sorted[i];
    const key = `${e.reviewer}\t${e.kind}`;
    if (e.decision === "remembered" || e.decision === "never") settled.add(key);
    if (ended.has(key)) continue;
    if (welcomed(e.decision) || e.decision === "later") {
      ended.add(key);
      continue;
    }
    if (!turnedDown(e.decision)) continue;
    const run = runs.get(key) ?? { count: 0, docs: new Set<string>(), latest: e.at };
    run.count++;
    run.docs.add(e.doc);
    runs.set(key, run);
  }
  let best: Suggestion | null = null;
  let longest = 0;
  let latest = -Infinity;
  for (const [key, run] of runs) {
    if (settled.has(key) || run.count < REJECTIONS || run.docs.size < DOCUMENTS) continue;
    if (run.count > longest || (run.count === longest && run.latest > latest)) {
      const [reviewer, kind] = key.split("\t");
      best = { reviewer, kind };
      longest = run.count;
      latest = run.latest;
    }
  }
  return best;
}

/** The log entries one decided proposal makes: one per change kind of each
 *  changed sentence. */
export function editDecisions(
  changes: { before: string; after: string; taken: boolean }[],
): Pick<DecisionEntry, "reviewer" | "kind" | "decision">[] {
  return changes.flatMap(({ before, after, taken }) =>
    classifyChange(before, after).map((kind) => ({
      reviewer: EDIT_REVIEWER,
      kind: kindKey(kind),
      decision: taken ? ("accept" as const) : ("reject" as const),
    })),
  );
}

/** "statistic" → "statistic claims"; "false_dichotomy" → "false dichotomy". */
function kindWords(kind: string): string {
  return kind.replace(/[_-]+/g, " ").trim();
}

function describeChange(kind: ChangeKind): { what: string; rule: string } {
  switch (kind.type) {
    case "swap": {
      const q = (s: string) => `“${s}”`;
      return {
        what: `changing ${q(kind.from)} to ${q(kind.to)}`,
        rule: `Keep ${q(kind.from)}; don't change it to ${q(kind.to)}.`,
      };
    }
    case "width":
      return kind.to === "half"
        ? { what: "making punctuation half-width", rule: "Keep full-width punctuation." }
        : { what: "making punctuation full-width", rule: "Keep half-width punctuation." };
    case "oxford":
      return kind.add
        ? { what: "adding the serial comma", rule: "Don't use the serial (Oxford) comma." }
        : { what: "removing the serial comma", rule: "Use the serial (Oxford) comma." };
    case "contractions":
      return kind.expand
        ? { what: "spelling out contractions", rule: "Keep contractions such as “don't” and “it's”." }
        : { what: "adding contractions", rule: "Don't use contractions; write “do not”, “it is”." };
    case "sentences":
      return kind.split
        ? { what: "splitting sentences", rule: "Don't split long sentences into shorter ones." }
        : { what: "merging sentences", rule: "Don't merge short sentences into longer ones." };
    case "length":
      return kind.shorter
        ? { what: "shortening passages", rule: "Don't shorten passages when editing." }
        : { what: "lengthening passages", rule: "Don't lengthen passages when editing." };
  }
}

/** The question for a suggestion and the requirement "Yes" remembers. */
export function describeSuggestion(s: Suggestion): { question: string; what: string; rule: string } {
  if (s.reviewer === EDIT_REVIEWER) {
    const kind = parseKindKey(s.kind);
    const { what, rule } = kind
      ? describeChange(kind)
      : { what: "this kind of edit", rule: "Avoid this kind of edit." };
    return { question: "Stop suggesting this kind of edit?", what: `You turned down ${what} several times.`, rule };
  }
  const name = REVIEWER_NAMES[s.reviewer as ReviewerId] ?? s.reviewer;
  const words = kindWords(s.kind);
  return {
    question: "Stop flagging this kind of thing?",
    what: `You dismissed ${name}'s ${words} comments several times.`,
    rule: `Don't comment on ${words} in my writing (${name}).`,
  };
}

/** Settings' line for a raised threshold, or null when it is at its base. */
export function thresholdNote(t: Threshold): string | null {
  if (t.current <= t.base + 1e-9) return null;
  const name = REVIEWER_NAMES[t.reviewer as ReviewerId] ?? t.reviewer;
  return `Writer shows fewer ${kindWords(t.kind)} comments from ${name} because you dismissed most of them.`;
}
