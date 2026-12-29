// The complete widget language. A workspace (including one suggested by a
// model) stores data, never markup, expressions, actions or editor commands.
export interface Widget {
  title: string;
  blocks: WidgetBlock[];
}

export const METRIC_LABELS = { words: "Words", characters: "Characters", minutes: "Reading time" } as const;

export type WidgetBlock =
  | { kind: "stat"; metric: keyof typeof METRIC_LABELS }
  | { kind: "goal"; target: number }
  | { kind: "sections"; chart: boolean }
  | { kind: "timer"; minutes: number }
  | { kind: "session" }
  | { kind: "text"; text: string }
  | { kind: "divider" };

export const BLOCK_LABELS: Record<WidgetBlock["kind"], string> = {
  stat: "Document statistic",
  goal: "Word goal",
  sections: "Sections",
  timer: "Countdown",
  session: "Session summary",
  text: "Text",
  divider: "Divider",
};

export const WIDGET_LIMITS = { widgets: 12, blocks: 12, title: 60, text: 500, target: 1_000_000, minutes: 180 } as const;

const defaults: Record<WidgetBlock["kind"], WidgetBlock> = {
  stat: { kind: "stat", metric: "words" },
  goal: { kind: "goal", target: 1000 },
  sections: { kind: "sections", chart: true },
  timer: { kind: "timer", minutes: 25 },
  session: { kind: "session" },
  text: { kind: "text", text: "What changes by the end of this scene?" },
  divider: { kind: "divider" },
};

export function defaultBlock(kind: WidgetBlock["kind"]): WidgetBlock {
  return { ...defaults[kind] };
}

export const WIDGET_TEMPLATES: Widget[] = [
  {
    title: "Document",
    blocks: [defaultBlock("stat"), { kind: "stat", metric: "characters" }, { kind: "stat", metric: "minutes" }],
  },
  { title: "Word goal", blocks: [defaultBlock("goal")] },
  { title: "Sections", blocks: [defaultBlock("sections")] },
  { title: "Writing sprint", blocks: [defaultBlock("timer"), defaultBlock("divider"), defaultBlock("session")] },
  { title: "Reminder", blocks: [defaultBlock("text")] },
];

export const WIDGET_GUIDE = `widgets: ordered array of 0–${WIDGET_LIMITS.widgets} objects {"title":"short name","blocks":[...]}. Nonblank one-line title up to ${WIDGET_LIMITS.title} characters. Combine 1–${WIDGET_LIMITS.blocks} blocks per widget in display order. Use only these shapes, exactly the fields shown:
{"kind":"stat","metric":"words"} document metric: "words", "characters" or "minutes" (reading time)
{"kind":"goal","target":1000} document word goal, integer 1–${WIDGET_LIMITS.target}
{"kind":"sections","chart":true} heading navigation and section word counts; false hides bars
{"kind":"timer","minutes":25} local countdown, integer 1–${WIDGET_LIMITS.minutes}
{"kind":"session"} elapsed time and net word change
{"kind":"text","text":"Reminder"} nonblank plain text up to ${WIDGET_LIMITS.text} characters
{"kind":"divider"}
No code, HTML, styles, links, expressions or custom actions.`;

function list(value: unknown, where: string, min: number, max: number): unknown[] {
  if (!Array.isArray(value) || value.length < min || value.length > max) {
    throw new Error(`${where} must be a list of ${min} to ${max} items.`);
  }
  // Only JSON arrays: length and an entry at every index, no extra keys.
  if (Reflect.ownKeys(value).length !== value.length + 1) throw new Error(`${where} isn't a plain list.`);
  return Array.from({ length: value.length }, (_, i) => Object.getOwnPropertyDescriptor(value, i)?.value);
}

function record(value: unknown, where: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) {
    throw new Error(`${where} must be an object.`);
  }
  for (const k of Reflect.ownKeys(value)) {
    if (typeof k !== "string" || !("value" in Object.getOwnPropertyDescriptor(value, k)!)) {
      throw new Error(`${where} must be plain data.`);
    }
  }
  return value as Record<string, unknown>;
}

function fields(value: Record<string, unknown>, where: string, names: string[]) {
  const keys = Object.getOwnPropertyNames(value);
  if (keys.length !== names.length || keys.some((k) => !names.includes(k))) {
    throw new Error(`${where} needs exactly these fields: ${names.join(", ")}.`);
  }
}

function text(value: unknown, where: string, max: number): string {
  if (typeof value !== "string" || value.length > max || !value.trim()) {
    throw new Error(`${where} needs 1 to ${max} characters of text.`);
  }
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)) throw new Error(`${where} contains a control character.`);
  return value;
}

function integer(value: unknown, where: string, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > max) {
    throw new Error(`${where} must be a whole number between 1 and ${max}.`);
  }
  return value;
}

function readBlock(value: unknown, where: string): WidgetBlock {
  const b = record(value, where);
  if (typeof b.kind !== "string" || !Object.hasOwn(defaults, b.kind)) throw new Error(`${where} has an unknown kind.`);
  const kind = b.kind as WidgetBlock["kind"];
  fields(b, where, Object.keys(defaults[kind]));
  switch (kind) {
    case "stat": {
      const metric = b.metric;
      if (metric !== "words" && metric !== "characters" && metric !== "minutes") throw new Error(`${where} has an unknown metric.`);
      return { kind, metric };
    }
    case "goal":
      return { kind, target: integer(b.target, `${where}'s word goal`, WIDGET_LIMITS.target) };
    case "sections":
      if (typeof b.chart !== "boolean") throw new Error(`${where}'s chart must be true or false.`);
      return { kind, chart: b.chart };
    case "timer":
      return { kind, minutes: integer(b.minutes, `${where}'s minutes`, WIDGET_LIMITS.minutes) };
    case "text":
      return { kind, text: text(b.text, where, WIDGET_LIMITS.text) };
    case "divider":
    case "session":
      return { kind };
  }
}

/** The same boundary for hand-edited, stored and generated widgets. Only
 *  copy the checked fields; no references to the input survive. */
export function validateWidgets(value: unknown): Widget[] {
  return list(value, "Widgets", 0, WIDGET_LIMITS.widgets).map((item, i) => {
    const where = `Widget ${i + 1}`;
    const widget = record(item, where);
    fields(widget, where, ["title", "blocks"]);
    const title = text(widget.title, `${where}'s title`, WIDGET_LIMITS.title);
    if (/[\r\n\u2028\u2029]/.test(title)) throw new Error(`${where}'s title must fit on one line.`);
    const blocks = list(widget.blocks, `${where}'s blocks`, 1, WIDGET_LIMITS.blocks);
    return { title, blocks: blocks.map((b, j) => readBlock(b, `${where}, block ${j + 1}`)) };
  });
}
