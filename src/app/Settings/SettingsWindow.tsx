// The Settings window (ARCHITECTURE.md section 6): Writing, Library, AI and
// About. Each tab reads the shared settings and sends patches to Rust, which
// saves them and broadcasts `settings-changed` to every window.

import { useEffect, useState, type ComponentType } from "react";
import { settings as api, type Settings, type SettingsPatch } from "../../platform/commands";
import { onMenuAction, onSettingsChanged } from "../../platform/events";
import { Switch } from "../Switch";
import { AboutTab } from "./AboutTab";
import { AiTab } from "./AiTab";
import { LibraryTab } from "./LibraryTab";
import { WritingTab } from "./WritingTab";

export interface TabProps {
  settings: Settings;
  update(patch: SettingsPatch): Promise<void>;
  version: string;
}

const TABS: { id: string; label: string; component: ComponentType<TabProps> }[] = [
  { id: "writing", label: "Writing", component: WritingTab },
  { id: "library", label: "Library", component: LibraryTab },
  { id: "ai", label: "AI", component: AiTab },
  { id: "about", label: "About", component: AboutTab },
];

export function SettingsWindow(props: { initialSettings: Settings; tab: string; version: string }) {
  const [settings, setSettings] = useState(props.initialSettings);
  const [tab, setTab] = useState(TABS.some((t) => t.id === props.tab) ? props.tab : "writing");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const subs = [
      onSettingsChanged(setSettings),
      onMenuAction((a) => a.startsWith("tab:") && setTab(a.slice(4))),
    ];
    return () => subs.forEach((p) => void p.then((un) => un()));
  }, []);

  useEffect(() => {
    const t = settings.writing.theme;
    if (t === "system") delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = t;
  }, [settings.writing.theme]);

  const update = async (patch: SettingsPatch) => {
    try {
      setSettings(await api.set(patch));
      setError(null);
    } catch (e) {
      setError(e instanceof Object && "message" in e ? String(e.message) : String(e));
    }
  };

  const Tab = TABS.find((t) => t.id === tab)!.component;
  return (
    <div className="flex h-screen flex-col bg-paper font-sans text-[13px] text-ink">
      <div data-tauri-drag-region className="flex h-14 shrink-0 items-end justify-center gap-1 pb-1">
        <div role="tablist" aria-label="Settings" className="flex gap-1">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={t.id === tab}
              onClick={() => setTab(t.id)}
              className={`rounded-md px-3 py-1 ${t.id === tab ? "bg-ink/10 font-medium" : "text-ink/70 hover:bg-ink/5"}`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>
      <div role="tabpanel" className="min-h-0 flex-1 overflow-y-auto border-t border-ink/10 px-10 py-6">
        {error && <p className="mb-4 rounded-md bg-ink/5 px-3 py-2">{error}</p>}
        <Tab settings={settings} update={update} version={props.version} />
      </div>
    </div>
  );
}

/** A labelled row: the label on the left, the control on the right. */
export function Row(props: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[10rem_1fr] items-start gap-4 py-2">
      <span className="pt-1 text-right text-ink/70">{props.label}</span>
      <div>
        {props.children}
        {props.hint && <p className="mt-1 text-[12px] text-ink-faint">{props.hint}</p>}
      </div>
    </div>
  );
}

export function Choice<T extends string>(props: {
  label: string;
  value: T;
  options: [T, string][];
  onChange(v: T): void;
}) {
  return (
    <div role="radiogroup" aria-label={props.label} className="inline-flex rounded-md bg-ink/5 p-0.5">
      {props.options.map(([v, text]) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={v === props.value}
          onClick={() => props.onChange(v)}
          className={`rounded px-3 py-0.5 ${v === props.value ? "bg-paper font-medium shadow-sm" : "text-ink/70"}`}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

export function Toggle(props: { label: string; checked: boolean; onChange(v: boolean): void }) {
  return (
    <label className="flex max-w-60 items-center justify-between gap-4 pt-1">
      {props.label}
      <Switch checked={props.checked} onChange={props.onChange} />
    </label>
  );
}

export function Button(props: { onClick(): void; children: React.ReactNode; disabled?: boolean }) {
  return (
    <button
      type="button"
      disabled={props.disabled}
      onClick={props.onClick}
      className="rounded-md border border-ink/15 bg-paper px-3 py-1 hover:bg-ink/5 disabled:opacity-50"
    >
      {props.children}
    </button>
  );
}
