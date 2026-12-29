import { useState } from "react";
import type { WritingSettings } from "../platform/commands";
import { BAR_MODES, FONTS, PANELS, PANEL_IDS, SIDES, STATUS_LABELS, STATUS_MODES, THEMES, WIDTHS, contrasting, type Appearance, type Workspace } from "./model";
import { TOOLBAR_LABELS } from "./toolbar";

export interface Controls {
  value: Workspace;
  update(change: Partial<Workspace>, group?: string): void;
}

const labels: Record<string, string> = {
  inherit: "From Settings", hover: "On hover", pinned: "Always", fade: "Fade when typing", dock: "Beside page", overlay: "Over page",
};
function Select<T extends string>({ label, options, value, set }: {
  label: string; options: readonly T[]; value: T; set(next: T): void;
}) {
  return (
    <label className="ws-row">
      {label}
      <select aria-label={label} value={value} onChange={(e) => set(e.target.value as T)}>
        {options.map((id) => <option key={id} value={id}>{labels[id] ?? id[0].toUpperCase() + id.slice(1)}</option>)}
      </select>
    </label>
  );
}
function Slider({ label, value, min, max, step = 1, set }: {
  label: string; value: number; min: number; max: number; step?: number; set(next: number): void;
}) {
  return (
    <label className="ws-row">
      {label}
      <input className="min-w-0 flex-1" type="range" aria-label={label} value={value} min={min} max={max} step={step}
        onChange={(e) => set(Number(e.target.value))} />
      <span className="w-7 text-right tabular-nums">{value}</span>
    </label>
  );
}

export function LayoutControls({ value, update }: Controls) {
  const { panels } = value;
  return (
    <>
      <Select label="Tabs" options={BAR_MODES} value={value.tabs} set={(tabs) => update({ tabs })} />
      {PANEL_IDS.map((id) => {
        const { min, max, title, modes } = PANELS[id];
        const panel = panels[id];
        const set = (change: Partial<typeof panel>, group?: string) => update({ panels: { ...panels, [id]: { ...panel, ...change } } }, group);
        return (
          <section key={id} className="ws-section">
            <Select label={title} options={modes} value={panel.mode} set={(mode) => set({ mode })} />
            {panel.mode !== "hidden" && (
              <>
                <Select label={`${title} side`} options={SIDES} value={panel.side} set={(side) => set({ side })} />
                <Slider label={`${title} width`} value={panel.width} min={min} max={max} set={(width) => set({ width }, id)} />
              </>
            )}
            {id === "widgets" && !value.widgets.length && <p className="ws-hint">Add a widget in Widgets to see this panel.</p>}
          </section>
        );
      })}
      <p className="ws-hint">Practice and Research only appear when opened. On narrow pages panels can fold away or float over the page.</p>
    </>
  );
}

const palettes = [
  { name: "Cream", paper: "#f5f0e6", ink: "#302c28", accent: "#9f4721" },
  { name: "Mist", paper: "#e8efec", ink: "#243632", accent: "#1a7168" },
  { name: "Dusk", paper: "#282732", ink: "#f1eaf4", accent: "#c8a8fa" },
];
export function StyleControls({ value, update, writing }: Controls & { writing: WritingSettings }) {
  const a = value.appearance;
  const set = (change: Partial<Appearance>, group?: string) => update({ appearance: { ...a, ...change } }, group);
  const defaults = { paper: "#fbfbfa", ink: "#1d1d1f", accent: "#3a7bd5" };
  return (
    <>
      <Select label="Base theme" options={THEMES} value={a.theme} set={(theme) => set({ theme, paper: null, ink: null })} />
      <div className="mt-3 flex gap-2">
        {palettes.map(({ name, ...colors }) => (
          <button type="button" className="ws-button flex-1" key={name} style={{ backgroundColor: colors.paper, color: colors.ink }}
            onClick={() => set(colors)}>{name}</button>
        ))}
      </div>
      <section className="ws-section">
        {(["paper", "ink", "accent"] as const).map((key) => (
          <label className="ws-row capitalize" key={key}>
            {key}
            <span className="ml-auto text-[12px] normal-case text-ink/70">{a[key] ?? "Default"}</span>
            <input type="color" aria-label={key} value={a[key] ?? defaults[key]} onChange={(e) => {
              const hex = e.target.value;
              if (key === "paper") set({ paper: hex, ink: a.ink ?? contrasting(hex) }, key);
              else if (key === "ink") set({ ink: hex, paper: a.paper ?? contrasting(hex) }, key);
              else set({ accent: hex }, key);
            }} />
          </label>
        ))}
        <button type="button" className="ws-button" onClick={() => set({ paper: null, ink: null, accent: null })}>Use theme colors</button>
      </section>
      <section className="ws-section">
        <Select label="Typeface" options={FONTS} value={a.font} set={(font) => set({ font })} />
        <Select label="Line width" options={WIDTHS} value={a.width} set={(width) => set({ width })} />
        <Slider label="Text size" min={12} max={32} value={a.fontSize ?? writing.size} set={(fontSize) => set({ fontSize }, "size")} />
        <Slider label="Line height" min={1.2} max={2.4} step={0.01} value={a.lineHeight} set={(lineHeight) => set({ lineHeight }, "leading")} />
        <button type="button" className="ws-button" onClick={() => set({ font: "inherit", width: "inherit", fontSize: null, lineHeight: 1.6 })}>Use default typography</button>
      </section>
    </>
  );
}

/** Visible entries come first, in display order. Hidden entries remain
 * discoverable, and re-enabling one appends it to the list. */
function Checklist<K extends string>({ items, names, set }: { items: K[]; names: Record<K, string>; set(items: K[]): void }) {
  const hidden = (Object.keys(names) as K[]).filter((key) => !items.includes(key));
  return (
    <ol className="mt-2">
      {[...items, ...hidden].map((key, i) => {
        const name = names[key];
        const enabled = i < items.length;
        return (
          <li key={key} className="flex items-center rounded px-1 hover:bg-ink/5">
            <label className="flex flex-1 items-center gap-2 py-1.5">
              <input type="checkbox" checked={enabled} onChange={() => set(enabled ? items.filter((id) => id !== key) : [...items, key])} />
              {name}
            </label>
            {enabled && [-1, 1].map((d) => (
              <button type="button" key={d} className="ws-icon" aria-label={`Move ${name} ${d < 0 ? "up" : "down"}`}
                disabled={i + d < 0 || i + d >= items.length} onClick={() => {
                  const next = [...items];
                  [next[i], next[i + d]] = [next[i + d], next[i]];
                  set(next);
                }}>
                {d < 0 ? "↑" : "↓"}
              </button>
            ))}
          </li>
        );
      })}
    </ol>
  );
}
export function BarControls({ value, update }: Controls) {
  const { status, toolbar } = value;
  const [target, setTarget] = useState<string>();
  return (
    <>
      <Select label="Status line" options={STATUS_MODES} value={status.mode} set={(mode) => update({ status: { ...status, mode } })} />
      {status.mode !== "hidden" && (
        <>
          <Checklist items={status.items} names={STATUS_LABELS} set={(items) => update({ status: { ...status, items } })} />
          {status.items.includes("word-goal") && (
            <label className="ws-row">Target words
              <input type="number" value={target ?? status.goal} min={1} max={1000000} step={1} onBlur={() => setTarget(undefined)}
                onChange={(e) => {
                  const goal = e.target.valueAsNumber;
                  if (Number.isInteger(goal) && goal >= 1 && goal <= 1000000) {
                    setTarget(undefined);
                    update({ status: { ...status, goal } }, "goal");
                  } else setTarget(e.target.value);
                }} />
            </label>
          )}
          <p className="ws-hint">Readability shows with Syntax Highlight on, after ten words.</p>
        </>
      )}
      <section className="ws-section">
        <Select label="Formatting bar" options={BAR_MODES} value={toolbar.mode} set={(mode) => update({ toolbar: { ...toolbar, mode } })} />
        {toolbar.mode !== "hidden" && <Checklist items={toolbar.items} names={TOOLBAR_LABELS} set={(items) => update({ toolbar: { ...toolbar, items } })} />}
      </section>
    </>
  );
}
