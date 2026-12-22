// Adapted from Textus (https://github.com/CatVinci-Studio/Textus), src/panels/ai/revision/pending-mapping.ts (mapPreviews, replayHistory), commit e25b701.
// Copyright (c) 2026 CatVinci Studio and the Textus contributors. MIT License; see THIRD_PARTY_NOTICES.md.

/** Proposed edits drawn in place with decorations only (ARCHITECTURE.md,
 *  section 12). The document changes only through `accept`, which calls
 *  `EditorHandle.replaceBlocks` once: one transaction, one undo step. */

import type { Node as ProseNode } from "prosemirror-model";
import { isHistoryTransaction } from "prosemirror-history";
import { Plugin, PluginKey, type Transaction } from "prosemirror-state";
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view";
import type { EditorHandle } from "../editor/editor-handle";
import type { Proposal } from "../platform/commands";
import { textWithPositions } from "./own-notes";
import { composeSentences, diffSentences, plainOf, type SentenceHunk } from "./sentence-diff";

/** One changed sentence (or run of them) and where its original is. */
export interface PendingChange {
  before: string;
  after: string;
  /** The original's words, or an empty range where an added sentence goes;
   *  null when it couldn't be found and the whole block is shown instead. */
  from: number;
  to: number;
  /** null: undecided, which Accept takes. */
  take: boolean | null;
}

export interface PendingEdit {
  from: number;
  to: number;
  /** The block's plain text when the proposal arrived: any edit to it drops
   *  the proposal (staleness). */
  expected: string;
  hunks: SentenceHunk[];
  changes: PendingChange[];
  /** The changes couldn't be placed sentence by sentence. */
  whole: boolean;
  wholeAfter: string;
}

export interface PendingProposal {
  id: string;
  requestId: number;
  note: string | null;
  edits: PendingEdit[];
}

interface Applied {
  proposal: PendingProposal;
  before: ProseNode;
  after: ProseNode;
  undone: boolean;
}

interface ProposalsState {
  proposals: PendingProposal[];
  applied: Applied[];
  decorations: DecorationSet;
}

type Meta =
  | { type: "add"; proposal: PendingProposal }
  | { type: "remove"; id: string }
  | { type: "decide"; id: string; index: number; take: boolean | null };

export const proposalsKey = new PluginKey<ProposalsState>("writer-proposals");
/** Accepts remembered for undo; older ones are rarely undone that far. */
const MAX_APPLIED = 20;

/** The proposals mapped through a change; one whose text the writer edited
 *  is dropped rather than risk applying it to the wrong text. */
function mapProposals(proposals: PendingProposal[], tr: Transaction): PendingProposal[] {
  let changed = false;
  const out = proposals.flatMap((p) => {
    const edits: PendingEdit[] = [];
    for (const e of p.edits) {
      const from = tr.mapping.map(e.from, -1);
      const to = tr.mapping.map(e.to, 1);
      if (from >= to || tr.doc.textBetween(from, to, "\n") !== e.expected) {
        changed = true;
        return [];
      }
      if (from === e.from && to === e.to) {
        edits.push(e);
        continue;
      }
      changed = true;
      edits.push({
        ...e,
        from,
        to,
        changes: e.changes.map((c) => ({ ...c, from: tr.mapping.map(c.from, -1), to: tr.mapping.map(c.to, 1) })),
      });
    }
    return [edits.every((e, i) => e === p.edits[i]) ? p : { ...p, edits }];
  });
  return changed ? out : proposals;
}

function widget(view: EditorView, p: PendingProposal, index: number, change: PendingChange, multi: boolean): HTMLElement {
  const span = document.createElement("span");
  span.className = "proposal-ins";
  // A sentence kept as it was shows only its choice.
  if (change.take !== false) span.textContent = (change.before && change.after ? " " : "") + plainOf(change.after).trim();
  if (multi) {
    const pick = (label: string, take: boolean, title: string) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `proposal-pick${change.take === take ? " proposal-pick-on" : ""}`;
      b.textContent = label;
      b.title = title;
      b.setAttribute("aria-label", title);
      b.addEventListener("mousedown", (e) => {
        e.preventDefault();
        view.dispatch(
          view.state.tr.setMeta(proposalsKey, { type: "decide", id: p.id, index, take: change.take === take ? null : take }),
        );
      });
      return b;
    };
    const picks = document.createElement("span");
    picks.className = "proposal-picks";
    picks.contentEditable = "false";
    picks.append(pick("✓", true, "Take this sentence"), pick("✕", false, "Keep the original sentence"));
    span.append(picks);
  }
  return span;
}

function decorate(doc: ProseNode, proposals: PendingProposal[]): DecorationSet {
  const decos: Decoration[] = [];
  for (const p of proposals) {
    const multi = p.edits.reduce((n, e) => n + (e.whole ? 1 : e.changes.length), 0) > 1;
    let index = 0;
    for (const e of p.edits) {
      if (e.whole) {
        decos.push(Decoration.inline(e.from, e.to, { class: "proposal-del" }));
        const span = document.createElement("span");
        span.className = "proposal-ins proposal-ins-block";
        span.textContent = e.wholeAfter;
        decos.push(Decoration.widget(e.to - 1, span, { side: 1, key: `${p.id}-w${index}`, ignoreSelection: true }));
        index++;
        continue;
      }
      for (const c of e.changes) {
        const i = index++;
        if (c.take !== false && c.to > c.from)
          decos.push(Decoration.inline(c.from, c.to, { class: "proposal-del", "data-proposal": p.id }));
        if (c.take !== false || multi)
          decos.push(
            Decoration.widget(c.to, (view) => widget(view, p, i, c, multi), {
              side: 1,
              key: `${p.id}-${i}-${c.take}`,
              ignoreSelection: true,
              stopEvent: () => true,
            }),
          );
      }
    }
  }
  return DecorationSet.create(doc, decos);
}

/** Places an edit's sentence changes in the block's plain text, in order;
 *  null when one can't be found. */
function locate(doc: ProseNode, from: number, to: number, hunks: SentenceHunk[]): PendingChange[] | null {
  const read = textWithPositions(doc, from, to, "\n");
  const end = (i: number) => (i > 0 ? read.pos(i - 1) + 1 : from + 1);
  let cursor = 0;
  const changes: PendingChange[] = [];
  for (const h of hunks) {
    const words = plainOf(h.before).trim();
    if (!words) {
      if (h.kind === "change") changes.push({ before: h.before, after: h.after, from: end(cursor), to: end(cursor), take: null });
      continue;
    }
    const at = read.text.indexOf(words, cursor);
    if (at === -1) return null;
    cursor = at + words.length;
    if (h.kind === "change") changes.push({ before: h.before, after: h.after, from: read.pos(at), to: end(cursor), take: null });
  }
  return changes;
}

export interface ProposalsController {
  plugin: Plugin<ProposalsState>;
  /** Shows a proposal; returns false when its blocks changed since it was asked for. */
  show(proposal: Proposal, requestId: number): boolean;
  /** Applies the taken changes in one step; returns the decided changes for the log. */
  accept(id: string): PendingChange[];
  reject(id: string): PendingChange[];
  decide(id: string, index: number, take: boolean | null): void;
}

export function createProposals(editor: EditorHandle, onChange: (proposals: PendingProposal[]) => void): ProposalsController {
  let accepting: PendingProposal | null = null;
  const plugin = new Plugin<ProposalsState>({
    key: proposalsKey,
    state: {
      init: () => ({ proposals: [], applied: [], decorations: DecorationSet.empty }),
      apply(tr, prev, oldState) {
        const meta = tr.getMeta(proposalsKey) as Meta | undefined;
        let { proposals, applied } = prev;
        if (tr.docChanged) {
          const replay = isHistoryTransaction(tr) ? replayHistory(tr, prev) : null;
          if (replay) ({ proposals, applied } = replay);
          else proposals = mapProposals(proposals, tr);
          if (accepting) {
            applied = [...applied, { proposal: accepting, before: oldState.doc, after: tr.doc, undone: false }].slice(-MAX_APPLIED);
            proposals = proposals.filter((p) => p.id !== accepting!.id);
          }
        }
        if (meta?.type === "add") proposals = [...proposals.filter((p) => p.id !== meta.proposal.id), meta.proposal];
        else if (meta?.type === "remove") proposals = proposals.filter((p) => p.id !== meta.id);
        else if (meta?.type === "decide")
          proposals = proposals.map((p) => {
            if (p.id !== meta.id) return p;
            let k = 0;
            return {
              ...p,
              edits: p.edits.map((e) => ({
                ...e,
                changes: e.changes.map((c) => (k++ === meta.index ? { ...c, take: meta.take } : c)),
              })),
            };
          });
        if (proposals === prev.proposals && applied === prev.applied)
          return tr.docChanged ? { ...prev, decorations: prev.decorations.map(tr.mapping, tr.doc) } : prev;
        return { proposals, applied, decorations: proposals === prev.proposals && !tr.docChanged ? prev.decorations : decorate(tr.doc, proposals) };
      },
    },
    props: { decorations: (state) => proposalsKey.getState(state)?.decorations },
    view() {
      let last: PendingProposal[] = [];
      return {
        update(view) {
          const now = proposalsKey.getState(view.state)?.proposals ?? [];
          if (now !== last) onChange((last = now));
        },
      };
    },
  });

  const find = (id: string) => proposalsKey.getState(editor.view.state)?.proposals.find((p) => p.id === id);
  const decided = (p: PendingProposal, taking: boolean) =>
    p.edits.flatMap((e) => e.changes.map((c) => ({ ...c, take: taking && c.take !== false })));

  return {
    plugin,
    show(proposal, requestId) {
      const { doc } = editor.view.state;
      const blocks = editor.blocks();
      const edits: PendingEdit[] = [];
      for (const edit of proposal.edits) {
        const block = blocks.find((b) => b.id === edit.blockId);
        if (!block || block.markdown.trim() !== edit.before.trim()) return false;
        const hunks = diffSentences(block.markdown, edit.after);
        const changes = locate(doc, block.from, block.to, hunks);
        edits.push({
          from: block.from,
          to: block.to,
          expected: doc.textBetween(block.from, block.to, "\n"),
          hunks,
          changes: changes ?? [{ before: block.markdown, after: edit.after, from: block.from, to: block.to, take: null }],
          whole: changes === null,
          wholeAfter: plainOf(edit.after).trim(),
        });
      }
      if (edits.length === 0) return false;
      edits.sort((a, b) => a.from - b.from);
      const pending: PendingProposal = { id: proposal.id, requestId, note: proposal.note, edits };
      editor.view.dispatch(editor.view.state.tr.setMeta(proposalsKey, { type: "add", proposal: pending }));
      return true;
    },
    accept(id) {
      const p = find(id);
      if (!p) return [];
      const changes = decided(p, true);
      if (!changes.some((c) => c.take)) return this.reject(id);
      // The blocks from the first edited one to the last, untouched ones
      // between them as they are: one replacement, so one undo step.
      const from = p.edits[0].from;
      const to = p.edits[p.edits.length - 1].to;
      const markdown = editor
        .blocks()
        .filter((b) => b.from >= from && b.to <= to)
        .map((b) => {
          const e = p.edits.find((x) => x.from === b.from);
          if (!e) return b.markdown.trim();
          if (e.whole) return (e.changes[0].take === false ? e.changes[0].before : e.changes[0].after).trim();
          return composeSentences(e.hunks, e.changes.map((c) => c.take !== false)).trim();
        })
        .join("\n\n");
      accepting = p;
      try {
        editor.replaceBlocks(from, to, markdown);
      } finally {
        accepting = null;
      }
      return changes;
    },
    reject(id) {
      const p = find(id);
      if (!p) return [];
      editor.view.dispatch(editor.view.state.tr.setMeta(proposalsKey, { type: "remove", id }));
      return decided(p, false);
    },
    decide(id, index, take) {
      editor.view.dispatch(editor.view.state.tr.setMeta(proposalsKey, { type: "decide", id, index, take }));
    },
  };
}

/** An undo or redo landing exactly on an accept's before or after: the
 *  proposal comes back or goes again. Null when nothing matched. */
function replayHistory(tr: Transaction, prev: ProposalsState): Pick<ProposalsState, "proposals" | "applied"> | null {
  if (prev.applied.length === 0) return null;
  const back: PendingProposal[] = [];
  const gone = new Set<string>();
  const applied = prev.applied.map((entry) => {
    if (!entry.undone && tr.doc.eq(entry.before)) {
      back.push(entry.proposal);
      return { ...entry, undone: true };
    }
    if (entry.undone && tr.doc.eq(entry.after)) {
      gone.add(entry.proposal.id);
      return { ...entry, undone: false };
    }
    return entry;
  });
  if (back.length === 0 && gone.size === 0) return null;
  // The others move with the undo, as with any edit; the restored ones were
  // recorded against exactly this document.
  const others = mapProposals(
    prev.proposals.filter((p) => !gone.has(p.id) && !back.some((b) => b.id === p.id)),
    tr,
  );
  return { proposals: [...others, ...back], applied };
}
