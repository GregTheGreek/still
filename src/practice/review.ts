// Practice feedback (ARCHITECTURE.md section 20): reading the model's answer
// to a review or a comparison. The answer is untrusted data: only the
// expected fields are read, notes are kept only when their quote is in the
// text that was sent, and everything is shown as plain text.

import { diffSentences } from "../review/sentence-diff";

export type Scope = "selection" | "draft";

export interface ReviewNote {
  kind: "keep" | "try";
  /** Words from the reviewed excerpt, exactly. */
  quote: string;
  effect: string;
  experiment?: string;
  /** Up to 32 characters around the quote in the excerpt, to find it again. */
  before: string;
  after: string;
  /** False when the quote occurs more than once in the excerpt: the note
   *  shows in Practice but not on the text. */
  anchored: boolean;
  dismissed?: boolean;
}

export interface Comparison {
  scope: Scope;
  /** The revised text that was sent. */
  excerpt: string;
  clearer?: string;
  lost?: string;
  unresolved?: string;
  created: string;
}

/** A session's latest feedback and the excerpt it was about. */
export interface Review {
  scope: Scope;
  excerpt: string;
  notes: ReviewNote[];
  missing?: string;
  created: string;
  comparison?: Comparison;
}

type Read<T> = { ok: true; value: T; dropped: number } | { ok: false; error: string };

const CONTEXT = 32;
const MAX_QUOTE = 400;
const MAX_TEXT = 600;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** The one JSON object in a reply, with or without a code fence. */
function jsonIn(reply: string): unknown {
  const a = reply.indexOf("{");
  const b = reply.lastIndexOf("}");
  if (a < 0 || b < a) return undefined;
  try {
    return JSON.parse(reply.slice(a, b + 1));
  } catch {
    return undefined;
  }
}

/** Plain text of at most MAX_TEXT characters, or undefined for anything else. */
function sentence(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const t = v.replace(/\s+/g, " ").trim();
  if (!t) return undefined;
  return t.length > MAX_TEXT ? `${t.slice(0, MAX_TEXT - 1)}…` : t;
}

/** Reads a review of `excerpt`: at most one Keep and one Try note, each
 *  quoting the excerpt exactly. A note whose quote isn't in the excerpt is
 *  dropped; one whose quote occurs more than once is kept unanchored. */
export function readReview(reply: string, excerpt: string, scope: Scope, created = new Date().toISOString()): Read<Review> {
  const value = jsonIn(reply);
  if (!isRecord(value)) return { ok: false, error: "The model didn't answer with feedback." };
  const unknown = Object.keys(value).filter((k) => k !== "notes" && k !== "missing");
  if (unknown.length) return { ok: false, error: `The model's answer has an unknown field “${unknown[0]}”.` };
  if (value.notes !== undefined && !Array.isArray(value.notes)) return { ok: false, error: "The model's notes weren't a list." };
  let dropped = 0;
  const notes: ReviewNote[] = [];
  for (const raw of (value.notes as unknown[] | undefined) ?? []) {
    const note = readNote(raw, excerpt);
    // Only the first Keep and the first Try: two notes at most.
    if (!note || notes.some((n) => n.kind === note.kind)) dropped++;
    else notes.push(note);
  }
  const missing = sentence(value.missing);
  if (!notes.length && !missing)
    return {
      ok: false,
      error: dropped ? "The model's notes didn't quote your text, so Still left them out." : "The model didn't give any feedback.",
    };
  notes.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "keep" ? -1 : 1));
  return { ok: true, value: { scope, excerpt, notes, ...(missing ? { missing } : {}), created }, dropped };
}

function readNote(raw: unknown, excerpt: string): ReviewNote | null {
  if (!isRecord(raw)) return null;
  const kind = raw.kind;
  if (kind !== "keep" && kind !== "try") return null;
  const allowed = kind === "try" ? ["kind", "quote", "effect", "experiment"] : ["kind", "quote", "effect"];
  if (Object.keys(raw).some((k) => !allowed.includes(k))) return null;
  const quote = typeof raw.quote === "string" ? raw.quote.trim() : "";
  const effect = sentence(raw.effect);
  if (!quote || quote.length > MAX_QUOTE || !effect) return null;
  const at = excerpt.indexOf(quote);
  // A fabricated quote: the words aren't in what was sent.
  if (at < 0) return null;
  const experiment = kind === "try" ? sentence(raw.experiment) : undefined;
  return {
    kind,
    quote,
    effect,
    ...(experiment ? { experiment } : {}),
    before: excerpt.slice(Math.max(0, at - CONTEXT), at),
    after: excerpt.slice(at + quote.length, at + quote.length + CONTEXT),
    anchored: excerpt.indexOf(quote, at + 1) < 0,
  };
}

/** Reads a comparison of `revised` with the reviewed excerpt: what became
 *  clearer, what was lost and what is unresolved, at least one of them. */
export function readComparison(reply: string, revised: string, scope: Scope, created = new Date().toISOString()): Read<Comparison> {
  const value = jsonIn(reply);
  if (!isRecord(value)) return { ok: false, error: "The model didn't answer with a comparison." };
  const keys = ["clearer", "lost", "unresolved"] as const;
  const unknown = Object.keys(value).filter((k) => !(keys as readonly string[]).includes(k));
  if (unknown.length) return { ok: false, error: `The model's answer has an unknown field “${unknown[0]}”.` };
  const parts = Object.fromEntries(keys.flatMap((k) => (sentence(value[k]) ? [[k, sentence(value[k])!]] : [])));
  if (!Object.keys(parts).length) return { ok: false, error: "The model didn't say how the revision changed the text." };
  return { ok: true, value: { scope, excerpt: revised, ...parts, created }, dropped: 0 };
}

/** The lines that changed between two versions, side by side, worked out
 *  here rather than taken from the model. */
export function changedLines(before: string, after: string, most = 3): { before: string; after: string }[] {
  return diffSentences(before.trim(), after.trim())
    .filter((h) => h.kind === "change")
    .map((h) => ({ before: h.before.trim(), after: h.after.trim() }))
    .slice(0, most);
}

/** The review no longer matches the draft: the writer edited the excerpt. */
export function isStale(review: Review, draftText: string): boolean {
  return !draftText.includes(review.excerpt.trim());
}
