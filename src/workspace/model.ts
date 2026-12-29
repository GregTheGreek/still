// The workspace contract. All channels (controls, model replies, files and
// saved settings) terminate here. Never interpret a key as a CSS property,
// invoke name, route, JS expression or a path through the settings object.
import { DEFAULT_TOOLBAR, TOOLBAR_LABELS, type ToolbarItem } from "./toolbar";
import { validateWidgets, type Widget } from "./widgets";

export const SIDES = ["left", "right"] as const;
export type Side = (typeof SIDES)[number];
export const PANELS = {
  library: { title: "Library", modes: ["hover", "pinned", "hidden"], side: "left", min: 200, max: 420, width: 256 },
  outline: { title: "Outline", modes: ["hidden", "fade", "pinned"], side: "left", min: 144, max: 360, width: 224 },
  widgets: { title: "Widgets", modes: ["pinned", "fade", "hidden"], side: "right", min: 180, max: 420, width: 240 },
  practice: { title: "Practice", modes: ["overlay", "dock"], side: "right", min: 288, max: 640, width: 352 },
  research: { title: "Research", modes: ["dock", "overlay"], side: "right", min: 288, max: 640, width: 380 },
} as const;
export type Panel = keyof typeof PANELS;
export const PANEL_IDS = Object.keys(PANELS) as Panel[];
export type PanelSettings = { [P in Panel]: { side: Side; width: number; mode: (typeof PANELS)[P]["modes"][number] } };
export const BAR_MODES = ["hover", "pinned", "hidden"] as const;
export const STATUS_MODES = ["fade", "pinned", "hidden"] as const;
export const STATUS_LABELS = {
  words: "Words", characters: "Characters", minutes: "Reading time", readability: "Readability", "word-goal": "Word goal",
} as const;
export type StatusItem = keyof typeof STATUS_LABELS;
export const FONTS = ["inherit", "mono", "sans", "serif"] as const;
export const WIDTHS = ["inherit", "narrow", "medium", "wide"] as const;
export const THEMES = ["inherit", "system", "light", "dark"] as const;
export interface Appearance {
  theme: (typeof THEMES)[number];
  font: (typeof FONTS)[number];
  fontSize: number | null;
  width: (typeof WIDTHS)[number];
  lineHeight: number;
  paper: string | null;
  ink: string | null;
  accent: string | null;
}
export interface Workspace {
  version: 1;
  name: string;
  panels: PanelSettings;
  tabs: (typeof BAR_MODES)[number];
  toolbar: { mode: (typeof BAR_MODES)[number]; items: ToolbarItem[] };
  status: { mode: (typeof STATUS_MODES)[number]; items: StatusItem[]; goal: number };
  appearance: Appearance;
  widgets: Widget[];
}
export interface Workspaces {
  revision: number;
  active: string | null;
  items: Workspace[];
}

export const STILL: Workspace = {
  version: 1, name: "Still",
  panels: Object.fromEntries(PANEL_IDS.map((id) => {
    const { side, width, modes } = PANELS[id];
    return [id, { side, width, mode: modes[0] }];
  })) as PanelSettings,
  tabs: "hover",
  toolbar: { mode: "hover", items: DEFAULT_TOOLBAR },
  status: { mode: "fade", items: ["words", "characters", "minutes", "readability"], goal: 1000 },
  appearance: { theme: "inherit", font: "inherit", fontSize: null, width: "inherit", lineHeight: 1.6, paper: null, ink: null, accent: null },
  widgets: [],
};
export const EMPTY: Workspaces = { revision: 0, active: null, items: [] };
export const MAX_BYTES = 64 * 1024;

/** Reject unknown AND missing keys, including __proto__. Build a new object
 * from the permitted fields, never spread values received across the bridge. */
export function fields(value: unknown, keys: readonly string[], title: string) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Expected ${title}.`);
  const invalid = Object.keys(value).find((key) => !keys.includes(key));
  if (invalid !== undefined) throw new Error(`Unknown ${title} field: ${invalid.slice(0, 40)}.`);
  for (const key of keys) if (!Object.hasOwn(value, key)) throw new Error(`Missing ${title} field: ${key}.`);
  return value as Record<string, unknown>;
}
export function choice<T extends string>(value: unknown, options: readonly T[], title: string): T {
  if (typeof value !== "string" || !options.includes(value as T)) throw new Error(`Invalid ${title}. Choose ${options.join(", ")}.`);
  return value as T;
}
export function number(value: unknown, min: number, max: number, title: string, integer = true): number {
  if (typeof value !== "number" || !Number.isFinite(value) || (integer && !Number.isInteger(value)) || value < min || value > max)
    throw new Error(`${title} must be ${min}–${max}.`);
  return value;
}
function color(value: unknown) {
  if (value === null) return null;
  if (typeof value !== "string" || !/^#[0-9a-f]{6}$/i.test(value)) throw new Error("Use a six-digit hex color, such as #f5f0e6.");
  return value;
}
function luminance(hex: string) {
  const channel = (at: number) => {
    const c = parseInt(hex.slice(at, at + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}
export const contrasting = (hex: string) => luminance(hex) > 0.179 ? "#000000" : "#ffffff";
export function contrast(paper: string, ink: string) {
  const p = luminance(paper) + 0.05;
  const i = luminance(ink) + 0.05;
  return Math.max(p / i, i / p);
}
export const TOKENS = {
  paper: color, ink: color, accent: color,
  theme: (v) => choice(v, THEMES, "theme"),
  font: (v) => choice(v, FONTS, "font"),
  width: (v) => choice(v, WIDTHS, "line width"),
  fontSize: (v) => v === null ? null : number(v, 12, 32, "Text size"),
  lineHeight: (v) => number(v, 1.2, 2.4, "Line height", false),
} satisfies { [K in keyof Appearance]: (v: unknown) => Appearance[K] };
export const TOKEN_KEYS = Object.keys(TOKENS) as (keyof Appearance)[];
function appearance(value: unknown): Appearance {
  const a = fields(value, TOKEN_KEYS, "appearance");
  const result = Object.fromEntries(TOKEN_KEYS.map((k) => [k, TOKENS[k](a[k])])) as unknown as Appearance;
  const { paper, ink } = result;
  if ((paper === null) !== (ink === null)) throw new Error("Set both paper and ink, or neither.");
  if (paper && ink && contrast(paper, ink) < 4.5) throw new Error("Paper and ink need more contrast (at least 4.5:1).");
  return result;
}
export function ordered<K extends string>(value: unknown, labels: Record<K, string>, title: string): K[] {
  const ids = Object.keys(labels) as K[];
  if (!Array.isArray(value) || value.length > ids.length || new Set(value).size !== value.length)
    throw new Error(`Expected a list of unique ${title} items.`);
  return value.map((v) => choice(v, ids, `${title} item`));
}
export function nameOf(value: unknown): string {
  if (typeof value !== "string" || !value || value !== value.trim() || [...value].length > 48 || /[\x00-\x1f\x7f]/.test(value))
    throw new Error("Name your workspace (1–48 characters, no leading or trailing space).");
  return value;
}
export function validateWorkspace(value: unknown): Workspace {
  const w = fields(value, Object.keys(STILL), "workspace");
  if (w.version !== 1) throw new Error("This workspace needs a different version of Still.");
  const p = fields(w.panels, PANEL_IDS, "panels");
  const panels = Object.fromEntries(PANEL_IDS.map((id) => {
    const def = PANELS[id];
    const v = fields(p[id], ["mode", "side", "width"], def.title);
    return [id, {
      mode: choice(v.mode, def.modes, `${def.title} mode`), side: choice(v.side, SIDES, "side"),
      width: number(v.width, def.min, def.max, `${def.title} width`),
    }];
  })) as PanelSettings;
  const toolbar = fields(w.toolbar, ["mode", "items"], "toolbar");
  const status = fields(w.status, ["mode", "items", "goal"], "status line");
  const result: Workspace = {
    version: 1, name: nameOf(w.name), panels, tabs: choice(w.tabs, BAR_MODES, "tab behavior"),
    toolbar: { mode: choice(toolbar.mode, BAR_MODES, "toolbar behavior"), items: ordered(toolbar.items, TOOLBAR_LABELS, "toolbar") },
    status: {
      mode: choice(status.mode, STATUS_MODES, "status behavior"), items: ordered(status.items, STATUS_LABELS, "status"),
      goal: number(status.goal, 1, 1_000_000, "Word goal"),
    },
    appearance: appearance(w.appearance), widgets: validateWidgets(w.widgets),
  };
  if (new TextEncoder().encode(JSON.stringify(result)).length > MAX_BYTES) throw new Error("This workspace is larger than 64 KB.");
  return result;
}
export function readWorkspaces(raw: unknown): Workspaces {
  if (raw == null) return EMPTY;
  const w = fields(raw, ["active", "items", "revision"], "workspace collection");
  if (!Array.isArray(w.items) || w.items.length > 32) throw new Error("Keep up to 32 saved workspaces.");
  const items = w.items.map(validateWorkspace);
  const names = new Set([STILL.name.toLowerCase()]);
  for (const item of items) {
    const key = item.name.toLowerCase();
    if (names.has(key)) throw new Error(`“${item.name}” is already in use. Choose a different name.`);
    names.add(key);
  }
  if (w.active !== null && !items.some((item) => item.name === w.active)) throw new Error("Unknown active workspace.");
  return { revision: number(w.revision, 0, Number.MAX_SAFE_INTEGER, "Workspace revision"), active: w.active as string | null, items };
}
export function current(book: Workspaces): Workspace {
  return book.items.find((item) => item.name === book.active) ?? STILL;
}
export function uniqueName(book: Workspaces, preferred: string) {
  const names = new Set([STILL, ...book.items].map((item) => item.name.toLowerCase()));
  let name = preferred;
  for (let i = 2; names.has(name.toLowerCase()); i++) name = `${[...preferred].slice(0, 44).join("").trimEnd()} ${i}`;
  return name;
}
/** Saving an edit to the built-in style creates a copy; imported profiles
 * also always get a fresh name. The default is never overwritten. */
export function replaceCurrent(book: Workspaces, workspace: Workspace, copy = false): Workspaces {
  const add = copy || book.active === null;
  let name = workspace.name;
  if (add) name = uniqueName(book, name.toLowerCase() === "still" ? "My workspace" : name);
  const item = validateWorkspace({ ...workspace, name });
  const items = add ? [...book.items, item] : book.items.map((old) => old.name === book.active ? item : old);
  if (items.length > 32) throw new Error("Keep up to 32 saved workspaces.");
  if ([STILL, ...items].some((w) => w !== item && w.name.toLowerCase() === name.toLowerCase()))
    throw new Error(`“${name}” is already in use. Choose a different name.`);
  return { revision: book.revision, active: name, items };
}
