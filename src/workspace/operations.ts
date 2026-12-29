import {
  BAR_MODES, choice, contrasting, fields, MAX_BYTES, number, ordered, PANEL_IDS, PANELS, SIDES,
  STATUS_LABELS, STATUS_MODES, TOKEN_KEYS, TOKENS, validateWorkspace, type Panel, type Workspace,
} from "./model";
import { TOOLBAR_LABELS } from "./toolbar";
import { validateWidgets, WIDGET_GUIDE } from "./widgets";

// Generated from the same registries the editor uses. This is also the full
// public API for an external assistant. It grants no access to the library.
export const CATALOG = `Return only one JSON array of 1–40 operations. Omit anything not requested. No code, CSS, paths, settings or document content. Operations apply in order, or not at all. If unsupported, return [].
{"op":"move","component":"outline","to":"right"} places a panel on left or right. Also reveals a hidden panel.
{"op":"resize","component":"outline","width":216} integer px.
{"op":"mode","component":"outline","mode":"pinned"}. Available panels (modes and width range):
${PANEL_IDS.map((id) => `${id}: ${PANELS[id].modes.join("|")} ${PANELS[id].min}–${PANELS[id].max}`).join("\n")}
Practice and research only appear when the writer opens them. Mode also accepts tabs or toolbar: hover|pinned|hidden, status: fade|pinned|hidden. Fade means hide while typing.
{"op":"hide","component":"characters"} or {"op":"show","component":"words"} for a status item, toolbar item or any component with a hidden mode.
{"op":"items","component":"toolbar","items":["bold","italic"]} replaces ordered list. Set the mode too if hidden.
toolbar items: ${Object.keys(TOOLBAR_LABELS).join(", ")}
status items: ${Object.keys(STATUS_LABELS).join(", ")}. Readability needs Syntax Highlight.
{"op":"goal","target":1000} sets 1–1000000 document words, adds word-goal to status and reveals status if hidden.
{"op":"setToken","key":"paper","value":"#f5f0e6"}. Allowed keys: paper, ink (pair with contrast >=4.5:1), accent (#rrggbb or null); font (inherit|mono|sans|serif); fontSize (integer 12–32 or null); width (inherit|narrow|medium|wide); lineHeight (1.2–2.4); theme (inherit|system|light|dark; to return to themes also reset paper to null).
{"op":"widgets","items":[...]} replaces the entire widgets list. Include widgets to keep. Reveals the widget panel if nonempty. ${WIDGET_GUIDE}`;

export function parseJSON(text: string) {
  if (new TextEncoder().encode(text).length > MAX_BYTES) throw new Error("Use less than 64 KB of JSON.");
  const body = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(body);
  try {
    return JSON.parse(fenced?.[1] ?? body) as unknown;
  } catch {
    throw new Error("Expected valid JSON. Nothing was changed.");
  }
}

const BARS = ["tabs", "toolbar", "status"] as const;
const visibility = [...BARS, "library", "outline", "widgets"] as const;

/** A small interpreter for untrusted JSON. Only a fixed set of operations
 * over a disposable draft, with one final check for cross-field constraints. */
export function applyOperations(base: Workspace, text: string): Workspace {
  const ops = parseJSON(text);
  if (!Array.isArray(ops) || ops.length > 40) throw new Error("Expected a JSON array of up to 40 workspace changes.");
  if (!ops.length) throw new Error("No supported changes. Try asking for a specific panel, color or widget.");
  const next = validateWorkspace(base);
  function mode(id: Panel | (typeof BARS)[number], value: unknown) {
    if (id === "tabs") next.tabs = choice(value, BAR_MODES, "tab mode");
    else if (id === "status") next.status.mode = choice(value, STATUS_MODES, "status mode");
    else if (id === "toolbar") next.toolbar.mode = choice(value, BAR_MODES, "toolbar mode");
    else next.panels[id].mode = choice(value, PANELS[id].modes, `${id} mode`);
  }
  for (const raw of ops) {
    const op = (...keys: string[]) => fields(raw, ["op", ...keys], "operation");
    switch (raw?.op) {
      case "move": {
        const { component, to } = op("component", "to");
        const panel = next.panels[choice(component, PANEL_IDS, "panel")];
        panel.side = choice(to, SIDES, "panel side");
        if (panel.mode === "hidden") panel.mode = "pinned";
        break;
      }
      case "resize": {
        const { component, width } = op("component", "width");
        const id = choice(component, PANEL_IDS, "panel");
        next.panels[id].width = number(width, PANELS[id].min, PANELS[id].max, `${id} width`);
        break;
      }
      case "mode": {
        const change = op("component", "mode");
        mode(choice(change.component, [...BARS, ...PANEL_IDS], "component"), change.mode);
        break;
      }
      case "hide":
      case "show": {
        const { component } = op("component");
        const show = raw.op === "show";
        if (typeof component === "string" && (Object.hasOwn(STATUS_LABELS, component) || Object.hasOwn(TOOLBAR_LABELS, component))) {
          const bar = Object.hasOwn(STATUS_LABELS, component) ? next.status : next.toolbar;
          const items: string[] = bar.items;
          if (show && !items.includes(component)) items.push(component);
          else if (!show && items.includes(component)) items.splice(items.indexOf(component), 1);
          if (show && bar.mode === "hidden") bar.mode = "pinned";
        } else mode(choice(component, visibility, "component"), show ? "pinned" : "hidden");
        break;
      }
      case "items": {
        const { component, items } = op("component", "items");
        const bar = choice(component, ["toolbar", "status"], "bar");
        if (bar === "toolbar") next.toolbar.items = ordered(items, TOOLBAR_LABELS, bar);
        else next.status.items = ordered(items, STATUS_LABELS, bar);
        break;
      }
      case "goal": {
        const { target } = op("target");
        next.status.goal = number(target, 1, 1_000_000, "Word goal");
        if (!next.status.items.includes("word-goal")) next.status.items.push("word-goal");
        if (next.status.mode === "hidden") next.status.mode = "fade";
        break;
      }
      case "setToken": {
        const { key, value } = op("key", "value");
        const token = choice(key, TOKEN_KEYS, "appearance token");
        Object.assign(next.appearance, { [token]: TOKENS[token](value) });
        if (value === null && (key === "paper" || key === "ink")) next.appearance.paper = next.appearance.ink = null;
        break;
      }
      case "widgets": {
        const { items } = op("items");
        next.widgets = validateWidgets(items);
        if (next.widgets.length && next.panels.widgets.mode === "hidden") next.panels.widgets.mode = "pinned";
        break;
      }
      default: throw new Error("Unsupported workspace operation. Nothing was changed.");
    }
  }
  const a = next.appearance;
  if (typeof a.paper === "string" && a.ink === null) a.ink = contrasting(a.paper);
  if (typeof a.ink === "string" && a.paper === null) a.paper = contrasting(a.ink);
  return validateWorkspace(next);
}
