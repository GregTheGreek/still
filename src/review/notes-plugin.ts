// Adapted from Textus (https://github.com/CatVinci-Studio/Textus), src/panels/ai/margin/review-notes-plugin.ts and src/panels/ai/revision/pending-mapping.ts, commit e25b701.
// Copyright (c) 2026 CatVinci Studio and the Textus contributors. MIT License; see THIRD_PARTY_NOTICES.md.

/** Keeps margin cards on their words through edits (ARCHITECTURE.md,
 *  section 9), and the ranges of reviews still running so their cards can
 *  be placed when they return. Which cards exist is decided outside. */

import { Plugin, PluginKey, type EditorState, type Transaction } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";

/** A card placed on its words. */
export interface PlacedNote {
  id: string;
  from: number;
  to: number;
  /** The words as they were placed. */
  quote: string;
  /** The writer edited inside the words: the card fades. */
  changed: boolean;
}

/** A block sent for review, followed through edits until its cards return. */
export interface PendingReview {
  blockId: string;
  from: number;
  to: number;
}

export interface NotesState {
  notes: PlacedNote[];
  pending: PendingReview[];
  /** The card under the pointer or selected: its words get an underline. */
  hot: string | null;
  decorations: DecorationSet;
}

type NotesMeta =
  | { type: "add"; notes: PlacedNote[] }
  | { type: "remove"; ids: string[] }
  | { type: "hot"; id: string | null }
  | { type: "pending"; review: PendingReview }
  | { type: "settled"; blockId: string };

export const notesKey = new PluginKey<NotesState>("writer-review-notes");

function mapNotes(notes: PlacedNote[], tr: Transaction): PlacedNote[] {
  let moved = false;
  const mapped = notes.flatMap((n) => {
    const from = tr.mapping.map(n.from, 1);
    const to = tr.mapping.map(n.to, -1);
    // The words were deleted: the card goes.
    if (from >= to) {
      moved = true;
      return [];
    }
    const changed = n.changed || tr.doc.textBetween(from, to, "\n") !== n.quote;
    if (from === n.from && to === n.to && changed === n.changed) return [n];
    moved = true;
    return [{ ...n, from, to, changed }];
  });
  // Typing elsewhere moves nothing: keep the array, so React isn't told
  // about every keystroke.
  return moved ? mapped : notes;
}

function mapPending(pending: PendingReview[], tr: Transaction): PendingReview[] {
  if (pending.length === 0) return pending;
  return pending.flatMap((p) => {
    const from = tr.mapping.map(p.from, -1);
    const to = tr.mapping.map(p.to, 1);
    return from < to ? [{ ...p, from, to }] : [];
  });
}

function decorate(state: Pick<NotesState, "notes" | "hot">, doc: Transaction["doc"]): DecorationSet {
  const hot = state.notes.find((n) => n.id === state.hot);
  if (!hot) return DecorationSet.empty;
  return DecorationSet.create(doc, [
    Decoration.inline(hot.from, hot.to, { class: "review-anchor-hot", "data-note": hot.id }),
  ]);
}

/** The plugin; `onChange` hears every change to the placed notes. */
export function notesPlugin(onChange: (notes: PlacedNote[], hot: string | null) => void) {
  return new Plugin<NotesState>({
    key: notesKey,
    state: {
      init: () => ({ notes: [], pending: [], hot: null, decorations: DecorationSet.empty }),
      apply(tr, prev) {
        const metas = (tr.getMeta(notesKey) as NotesMeta[] | undefined) ?? [];
        let { notes, pending, hot } = prev;
        if (tr.docChanged) {
          notes = mapNotes(notes, tr);
          pending = mapPending(pending, tr);
        }
        for (const meta of metas) {
          if (meta.type === "add") {
            const ids = new Set(meta.notes.map((n) => n.id));
            notes = [...notes.filter((n) => !ids.has(n.id)), ...meta.notes];
          } else if (meta.type === "remove") {
            const ids = new Set(meta.ids);
            notes = notes.filter((n) => !ids.has(n.id));
          } else if (meta.type === "hot") hot = meta.id;
          else if (meta.type === "pending")
            pending = [...pending.filter((p) => p.blockId !== meta.review.blockId), meta.review];
          else pending = pending.filter((p) => p.blockId !== meta.blockId);
        }
        if (hot && !notes.some((n) => n.id === hot)) hot = null;
        if (notes === prev.notes && pending === prev.pending && hot === prev.hot)
          return tr.docChanged ? { ...prev, decorations: prev.decorations.map(tr.mapping, tr.doc) } : prev;
        const decorations =
          notes === prev.notes && hot === prev.hot && !tr.docChanged
            ? prev.decorations
            : decorate({ notes, hot }, tr.doc);
        return { notes, pending, hot, decorations };
      },
    },
    props: {
      decorations: (state) => notesKey.getState(state)?.decorations,
    },
    view() {
      let last: NotesState | undefined;
      return {
        update(view) {
          const now = notesKey.getState(view.state);
          if (now && (now.notes !== last?.notes || now.hot !== last?.hot)) onChange(now.notes, now.hot);
          last = now;
        },
      };
    },
  });
}

export const notesOf = (state: EditorState) => notesKey.getState(state) ?? { notes: [], pending: [], hot: null };

/** Adds `meta` to the changes `tr` makes to the notes; several apply in order. */
export const notesMeta = (tr: Transaction, meta: NotesMeta) =>
  tr.setMeta(notesKey, [...((tr.getMeta(notesKey) as NotesMeta[] | undefined) ?? []), meta]);
