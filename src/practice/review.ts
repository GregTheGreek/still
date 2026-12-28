// Practice feedback (ARCHITECTURE.md section 20): reading the model's answer
// to a review or a comparison. The answer is untrusted data: only the
// expected fields are read, every quote is checked against the text that was
// sent and dropped when it isn't there, and everything shows as plain text.

import { diffSentences } from "../review/sentence-diff";

export type Scope = "selection" | "draft";

/** Words from the text that was sent, found there by Still. */
export interface Quote {
  /** The words as they are in the text, even when the model changed the
   *  quotation marks or spacing. */
  text: string;
  /** Up to 32 characters around the words, to find them again. */
  before: string;
  after: string;
  /** The words occur once, within one paragraph, so a click can select them. */
  anchored: boolean;
}

/** One point of a review or comparison: a headline, the lines it is about
 *  (possibly none), why, and for something to improve, what to try. */
export interface Point {
  point: string;
  quotes: Quote[];
  why: string;
  try?: string;
}

/** A session's latest feedback and the excerpt it was about. */
export interface Review {
  scope: Scope;
  excerpt: string;
  /** How the text did on the session's focus. */
  summary: string;
  works: Point[];
  improve: Point[];
  /** The model's answer to the session's question: a line and why. */
  lookBack?: { quote: Quote; why: string };
  /** One piece of advice for the next session. */
  next?: string;
  /** What the text lacks for the model to answer the question. */
  missing?: string;
  created: string;
  comparison?: Comparison;
}

/** The revision compared with the reviewed excerpt. Quotes in `clearer` and
 *  `unresolved` are from the revision; quotes in `lost` are from the
 *  reviewed excerpt and are never anchored. */
export interface Comparison {
  scope: Scope;
  /** The revised text that was sent. */
  excerpt: string;
  summary: string;
  clearer: Point[];
  lost: Point[];
  unresolved: Point[];
  next?: string;
  created: string;
}

type Read<T> = { ok: true; value: T; dropped: number } | { ok: false; error: string };

const CONTEXT = 32;
const MAX_QUOTE = 400;
const MAX_POINTS = 5;
const MAX_QUOTES = 3;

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

/** Plain text of at most `most` characters, or undefined for anything else.
 *  Markdown emphasis and code marks a model adds anyway are taken out. */
function plain(v: unknown, most: number): string | undefined {
  if (typeof v !== "string") return undefined;
  const t = v
    .replace(/\*\*|__|`/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!t) return undefined;
  return t.length > most ? `${t.slice(0, most - 1)}…` : t;
}

const FOLD: Record<string, string> = { "‘": "'", "’": "'", "“": '"', "”": '"', "–": "-", "—": "-" };

/** `s` with typographic quotes and dashes made plain and each run of
 *  whitespace made one space, and where each of its characters came from. */
function fold(s: string): { text: string; from: number[] } {
  let text = "";
  const from: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (/\s/.test(c)) {
      if (text.endsWith(" ")) continue;
      text += " ";
    } else text += FOLD[c] ?? c;
    from.push(i);
  }
  return { text, from };
}

/** Finds a quote the model gave in `source`: exactly, or with only its
 *  quotation marks, dashes, spacing or a leading or trailing ellipsis
 *  changed. Null when the words aren't there: a fabricated quote. */
export function findQuote(raw: unknown, source: string): Quote | null {
  if (typeof raw !== "string") return null;
  let q = raw.trim();
  // Quotation marks around the whole quote, then an ellipsis that shortens it.
  if (q.length > 2 && /^["'“‘]/.test(q) && /["'”’]$/.test(q)) q = q.slice(1, -1).trim();
  q = q.replace(/^(?:\.\.\.|…)\s*/, "").replace(/\s*(?:\.\.\.|…)$/, "");
  let wanted = fold(q).text;
  const hay = fold(source);
  let at = hay.text.indexOf(wanted);
  // Dialogue quoted as a sentence: "Foggy as always." for "Foggy as always,".
  if (at < 0 && /[.,!?;:]$/.test(wanted)) {
    wanted = wanted.slice(0, -1);
    at = hay.text.indexOf(wanted);
  }
  if (at < 0 || wanted.length < 2 || wanted.length > MAX_QUOTE) return null;
  const start = hay.from[at];
  const end = hay.from[at + wanted.length - 1] + 1;
  const text = source.slice(start, end);
  const once = hay.text.indexOf(wanted, at + 1) < 0;
  return {
    text,
    before: source.slice(Math.max(0, start - CONTEXT), start),
    after: source.slice(end, end + CONTEXT),
    anchored: once && !text.includes("\n"),
  };
}

/** Reads a list of points. A point is dropped when it has fields it
 *  shouldn't, lacks a headline or a reason, or quotes only words that
 *  aren't in `source`; a quote that isn't there is dropped from its point. */
function readPoints(v: unknown, source: string, withTry: boolean, count: { dropped: number }): Point[] | null {
  if (v === undefined) return [];
  if (!Array.isArray(v)) return null;
  const allowed = withTry ? ["point", "quotes", "why", "try"] : ["point", "quotes", "why"];
  const out: Point[] = [];
  for (const raw of v) {
    if (out.length === MAX_POINTS || !isRecord(raw) || Object.keys(raw).some((k) => !allowed.includes(k))) {
      count.dropped++;
      continue;
    }
    const point = plain(raw.point, 200);
    const why = plain(raw.why, 900);
    // Two lines joined as "A" / "B" are two quotes.
    const given = (Array.isArray(raw.quotes) ? raw.quotes : [raw.quotes])
      .flatMap((q) => (typeof q === "string" ? q.split(/\s+\/\s+/) : q === undefined ? [] : [q]))
      .slice(0, MAX_QUOTES);
    const quotes = given.flatMap((q) => findQuote(q, source) ?? []);
    count.dropped += given.length - quotes.length;
    // A point about words that aren't there isn't about this text.
    if (!point || !why || (given.length > 0 && quotes.length === 0)) {
      count.dropped++;
      continue;
    }
    const tryThis = withTry ? plain(raw.try, 500) : undefined;
    out.push({ point, quotes, why, ...(tryThis ? { try: tryThis } : {}) });
  }
  return out;
}

const REVIEW_FIELDS = ["summary", "works", "improve", "lookBack", "next", "missing"];

/** Reads a review of `excerpt`: how it did on the focus, what works, what to
 *  improve, an answer to the question and advice for next time, keeping
 *  only quotes that are in the excerpt. */
export function readReview(reply: string, excerpt: string, scope: Scope, created = new Date().toISOString()): Read<Review> {
  const value = jsonIn(reply);
  if (!isRecord(value)) return { ok: false, error: "The model didn't answer with feedback." };
  const unknown = Object.keys(value).filter((k) => !REVIEW_FIELDS.includes(k));
  if (unknown.length) return { ok: false, error: `The model's answer has an unknown field “${unknown[0]}”.` };
  const count = { dropped: 0 };
  const works = readPoints(value.works, excerpt, false, count);
  const improve = readPoints(value.improve, excerpt, true, count);
  if (!works || !improve) return { ok: false, error: "The model's feedback wasn't in lists." };
  let lookBack: Review["lookBack"];
  if (value.lookBack !== undefined) {
    const lb = isRecord(value.lookBack) ? value.lookBack : {};
    const quote = findQuote(lb.quote, excerpt);
    const why = plain(lb.why, 900);
    if (quote && why && Object.keys(lb).every((k) => k === "quote" || k === "why")) lookBack = { quote, why };
    else count.dropped++;
  }
  const summary = plain(value.summary, 900) ?? "";
  const next = plain(value.next, 600);
  const missing = plain(value.missing, 600);
  if (!summary && !works.length && !improve.length && !lookBack && !missing)
    return {
      ok: false,
      error: count.dropped ? "The model's feedback didn't quote your text, so Still left it out." : "The model didn't give any feedback.",
    };
  return {
    ok: true,
    value: {
      scope,
      excerpt,
      summary,
      works,
      improve,
      ...(lookBack ? { lookBack } : {}),
      ...(next ? { next } : {}),
      ...(missing ? { missing } : {}),
      created,
    },
    dropped: count.dropped,
  };
}

const COMPARE_FIELDS = ["summary", "clearer", "lost", "unresolved", "next"];

/** Reads a comparison of `revised` with `previous`, the reviewed excerpt:
 *  what became clearer, what was lost and what is unresolved. */
export function readComparison(
  reply: string,
  previous: string,
  revised: string,
  scope: Scope,
  created = new Date().toISOString(),
): Read<Comparison> {
  const value = jsonIn(reply);
  if (!isRecord(value)) return { ok: false, error: "The model didn't answer with a comparison." };
  const unknown = Object.keys(value).filter((k) => !COMPARE_FIELDS.includes(k));
  if (unknown.length) return { ok: false, error: `The model's answer has an unknown field “${unknown[0]}”.` };
  const count = { dropped: 0 };
  const clearer = readPoints(value.clearer, revised, false, count);
  const lost = readPoints(value.lost, previous, false, count)?.map((p) => ({ ...p, quotes: p.quotes.map((q) => ({ ...q, anchored: false })) }));
  const unresolved = readPoints(value.unresolved, revised, false, count);
  if (!clearer || !lost || !unresolved) return { ok: false, error: "The model's comparison wasn't in lists." };
  const summary = plain(value.summary, 900) ?? "";
  const next = plain(value.next, 600);
  if (!summary && !clearer.length && !lost.length && !unresolved.length)
    return { ok: false, error: "The model didn't say how the revision changed the text." };
  return { ok: true, value: { scope, excerpt: revised, summary, clearer, lost, unresolved, ...(next ? { next } : {}), created }, dropped: count.dropped };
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
