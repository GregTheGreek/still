// Practice plans (ARCHITECTURE.md section 20): the one small structure both import
// paths produce, the finished-plan Markdown format that works with AI off,
// and the checks every plan passes before the writer sees a preview.
// Course text is data: nothing here interprets it beyond this format.

export interface Session {
  title: string;
  exercise: string;
  /** The skill and what a reader looks for in the draft; the reflection
   *  question stands in for it when a course leaves it out. */
  focus?: string;
  reflection: string;
  /** An earlier session number, starting at 1, whose draft this one builds on. */
  revisit?: number;
}

export interface Plan {
  title: string;
  sessions: Session[];
}

export type Checked = { ok: true; plan: Plan } | { ok: false; errors: string[] };

export const MAX_IMPORT_BYTES = 64 * 1024;
export const MAX_SESSIONS = 30;
const MAX_WARNINGS = 10;
const MAX_WARNING_CHARS = 300;

/** Shown when a file isn't a finished plan. */
export const FORMAT_EXAMPLE = `# One choice

Anything before the first exercise is an introduction and is skipped.

## Two needs

Give two people conflicting needs. End on a visible action.

**Look back** Which line shows what changed between them?

## The other side
Revisit 1

Retell the encounter through the other person's eyes. Keep one gesture identical and change its meaning.

**Focus** Point of view: the same gesture means something else from the other side of the desk.

**Look back** What does the repeated gesture mean now?`;

const LOOK_BACK = /^\*\*look back\b[^*\n]*\*\*[ \t]*[:.—–-]?\s*/i;
const FOCUS = /^\*\*focus\b[^*\n]*\*\*[ \t]*[:.—–-]?\s*/i;
const REVISIT = /^revisit\s+(\d+)\s*$/i;
const H1 = /^#[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;
const H2 = /^##[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;
const FENCE = /^(```|~~~)/;

/** Lines outside code fences, where a `#` or `##` line would be a heading. */
function unfenced(text: string): string[] {
  let fenced = false;
  return text.split("\n").filter((l) => {
    if (FENCE.test(l.trim())) fenced = !fenced;
    return !fenced && !FENCE.test(l.trim());
  });
}

export function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

function paragraphsOf(lines: string[]): string[] {
  return lines
    .join("\n")
    .split(/\n[ \t]*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
}

/** Reads a finished plan: one `#` title, one `##` heading per exercise, each
 *  ending with a paragraph that begins `**Look back**`, an optional
 *  `Revisit N` line under a heading, and an optional paragraph beginning
 *  `**Focus**`. Text before the first exercise is skipped. */
export function parsePlanMarkdown(text: string): Checked {
  if (byteLength(text) > MAX_IMPORT_BYTES) {
    return { ok: false, errors: ["The file is larger than 64 KB. Practice imports smaller courses."] };
  }
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const errors: string[] = [];
  const titles: string[] = [];
  const sections: { title: string; body: string[] }[] = [];
  let fenced = false;
  for (const line of lines) {
    if (FENCE.test(line.trim())) fenced = !fenced;
    const h2 = fenced ? null : H2.exec(line);
    const h1 = fenced || h2 ? null : H1.exec(line);
    if (h2) {
      sections.push({ title: h2[1].trim(), body: [] });
    } else if (h1) {
      if (sections.length) errors.push(`The title “${h1[1].trim()}” comes after the first exercise; put the one # title at the top.`);
      titles.push(h1[1].trim());
    } else if (sections.length) {
      sections[sections.length - 1].body.push(line);
    }
  }
  if (titles.length === 0) errors.push("The file needs one title on a line starting with “# ”.");
  if (titles.length > 1) errors.push(`The file has ${titles.length} # titles; a plan has one.`);
  if (sections.length === 0) errors.push("The file has no exercises. Start each one with a line beginning “## ”.");

  const sessions: Session[] = sections.map((s, i) => {
    const n = i + 1;
    const body = [...s.body];
    while (body.length && !body[0].trim()) body.shift();
    let revisit: number | undefined;
    const r = body.length ? REVISIT.exec(body[0].trim()) : null;
    if (r) {
      revisit = Number(r[1]);
      body.shift();
    }
    const paras = paragraphsOf(body);
    const last = paras[paras.length - 1] ?? "";
    if (!LOOK_BACK.test(last)) {
      errors.push(`Exercise ${n}, “${s.title}”, should end with a paragraph beginning **Look back**.`);
      return { title: s.title, exercise: paras.join("\n\n"), reflection: "" };
    }
    const rest = paras.slice(0, -1);
    const focuses = rest.filter((p) => FOCUS.test(p));
    if (focuses.length > 1) errors.push(`Exercise ${n}, “${s.title}”, has ${focuses.length} **Focus** paragraphs; it can have one.`);
    const focus = focuses[0]?.replace(FOCUS, "").trim();
    return {
      title: s.title,
      exercise: rest.filter((p) => !FOCUS.test(p)).join("\n\n"),
      ...(focus ? { focus } : {}),
      reflection: last.replace(LOOK_BACK, "").trim(),
      ...(revisit !== undefined ? { revisit } : {}),
    };
  });
  if (errors.length) return { ok: false, errors };
  return validatePlan({ title: titles[0], sessions });
}

/** The plan as a finished Markdown plan, which `parsePlanMarkdown` reads back
 *  unchanged. It holds only the plan: no drafts and no progress. */
export function planToMarkdown(plan: Plan): string {
  const parts = [`# ${plan.title}`];
  for (const s of plan.sessions) {
    parts.push(`## ${s.title}${s.revisit ? `\nRevisit ${s.revisit}` : ""}`, s.exercise);
    if (s.focus) parts.push(`**Focus** ${s.focus}`);
    parts.push(`**Look back** ${s.reflection}`);
  }
  return parts.join("\n\n") + "\n";
}

const PLAN_KEYS = new Set(["title", "sessions"]);
const SESSION_KEYS = new Set(["title", "exercise", "focus", "reflection", "revisit"]);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Checks a plan from either path: required fields filled in, no unknown
 *  fields, 1 to 30 sessions, references only to earlier sessions, and text
 *  that survives export as a finished plan. */
export function validatePlan(value: unknown): Checked {
  const errors: string[] = [];
  if (!isRecord(value)) return { ok: false, errors: ["The plan isn't an object with a title and sessions."] };
  for (const k of Object.keys(value)) if (!PLAN_KEYS.has(k)) errors.push(`The plan has an unknown field “${k}”.`);
  const title = typeof value.title === "string" ? value.title.trim() : "";
  if (!title) errors.push("The plan needs a title.");
  else if (title.includes("\n")) errors.push("The plan's title must fit on one line.");
  const raw = Array.isArray(value.sessions) ? value.sessions : null;
  if (!raw) errors.push("The plan needs a list of sessions.");
  else if (raw.length < 1 || raw.length > MAX_SESSIONS) errors.push(`A plan has 1 to ${MAX_SESSIONS} sessions; this one has ${raw.length}.`);
  const sessions: Session[] = [];
  (raw ?? []).forEach((s, i) => {
    const n = i + 1;
    if (!isRecord(s)) {
      errors.push(`Session ${n} isn't an object.`);
      return;
    }
    for (const k of Object.keys(s)) if (!SESSION_KEYS.has(k)) errors.push(`Session ${n} has an unknown field “${k}”.`);
    const field = (k: "title" | "exercise" | "focus" | "reflection") => (typeof s[k] === "string" ? (s[k] as string).trim() : "");
    const t = field("title");
    const exercise = field("exercise");
    const reflection = field("reflection");
    const focus = field("focus");
    if (s.focus !== undefined && s.focus !== null && typeof s.focus !== "string") errors.push(`Session ${n}'s focus must be text.`);
    if (!t) errors.push(`Session ${n} needs a title.`);
    else if (t.includes("\n")) errors.push(`Session ${n}'s title must fit on one line.`);
    if (!exercise) errors.push(`Session ${n} needs an exercise.`);
    else if (unfenced(exercise).some((l) => /^#{1,2}[ \t]/.test(l))) errors.push(`Session ${n}'s exercise can't contain # or ## headings.`);
    else if (REVISIT.test(exercise.split("\n")[0].trim())) errors.push(`Session ${n}'s exercise can't start with a Revisit line.`);
    else if (paragraphsOf(exercise.split("\n")).some((p) => FOCUS.test(p))) errors.push(`Session ${n}'s exercise can't contain a **Focus** paragraph; give the focus on its own.`);
    if (focus && (/\n[ \t]*\n/.test(focus) || focus.split("\n").some((l) => /^#{1,2}[ \t]/.test(l))))
      errors.push(`Session ${n}'s focus must be one paragraph.`);
    if (!reflection) errors.push(`Session ${n} needs a Look back question.`);
    else if (/\n[ \t]*\n/.test(reflection) || reflection.split("\n").some((l) => /^#{1,2}[ \t]/.test(l)))
      errors.push(`Session ${n}'s Look back question must be one paragraph.`);
    // An empty focus is the same as none: the question is the criterion.
    const session: Session = { title: t, exercise, ...(focus ? { focus } : {}), reflection };
    if (s.revisit !== undefined && s.revisit !== null) {
      const r = s.revisit;
      if (typeof r !== "number" || !Number.isInteger(r) || r < 1 || r >= n) {
        errors.push(`Session ${n} revisits ${JSON.stringify(r)}, but it can only revisit an earlier session (1 to ${n - 1}).`);
      } else {
        session.revisit = r;
      }
    }
    sessions.push(session);
  });
  if (errors.length) return { ok: false, errors };
  const plan = { title, sessions };
  if (byteLength(planToMarkdown(plan)) > MAX_IMPORT_BYTES) return { ok: false, errors: ["The plan is larger than 64 KB."] };
  return { ok: true, plan };
}

/** Reads the model's answer to Adapt: one JSON object with `plan` and
 *  `warnings`. The warnings are advisory text to show, nothing more. */
export function parseAdaptReply(text: string): (Checked & { ok: false }) | { ok: true; plan: Plan; warnings: string[] } {
  let body = text.trim().replace(/^```(?:json)?\s*\n?/i, "").replace(/\n?```\s*$/, "");
  if (!body.startsWith("{")) {
    const a = body.indexOf("{");
    const b = body.lastIndexOf("}");
    if (a < 0 || b < a) return { ok: false, errors: ["The model didn't answer with a plan."] };
    body = body.slice(a, b + 1);
  }
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return { ok: false, errors: ["The model's answer wasn't valid JSON."] };
  }
  if (!isRecord(value)) return { ok: false, errors: ["The model didn't answer with a plan."] };
  const unknown = Object.keys(value).filter((k) => k !== "plan" && k !== "warnings");
  if (unknown.length) return { ok: false, errors: unknown.map((k) => `The model's answer has an unknown field “${k}”.`) };
  const w = value.warnings ?? [];
  if (!Array.isArray(w) || w.some((x) => typeof x !== "string")) {
    return { ok: false, errors: ["The model's warnings weren't a list of sentences."] };
  }
  const checked = validatePlan(value.plan);
  if (!checked.ok) return checked;
  const warnings = (w as string[])
    .map((x) => x.trim())
    .filter(Boolean)
    .slice(0, MAX_WARNINGS)
    .map((x) => (x.length > MAX_WARNING_CHARS ? `${x.slice(0, MAX_WARNING_CHARS - 1)}…` : x));
  return { ok: true, plan: checked.plan, warnings };
}

/** Splits course text into paragraphs for display as plain text. Lines of a
 *  paragraph join with spaces, except list items, which keep their lines. */
export function displayParagraphs(text: string): string[] {
  return paragraphsOf(text.split("\n")).map((p) =>
    p
      .split("\n")
      .map((l) => l.trim())
      .reduce((acc, l) => (acc && !/^([-*+]|\d+[.)])\s/.test(l) ? `${acc} ${l}` : acc ? `${acc}\n${l}` : l), ""),
  );
}
