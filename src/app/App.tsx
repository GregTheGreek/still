// Each window asks Rust what it shows: a document or the Settings window.
import { useEffect, useState } from "react";
import { errorMessage, settings, windows, type Settings, type WindowInit } from "../platform/commands";
import { SettingsWindow } from "./Settings/SettingsWindow";
import { DocumentWindow } from "./Window";

export function App() {
  const [state, setState] = useState<{ init: WindowInit; settings: Settings } | { error: string } | null>(null);

  useEffect(() => {
    Promise.all([windows.init(), settings.get()])
      .then(([init, s]) => setState({ init, settings: s }))
      .catch((e) => setState({ error: errorMessage(e) }));
  }, []);

  if (!state) return <div className="h-screen bg-paper" data-tauri-drag-region />;
  if ("error" in state) {
    return <p className="p-16 font-sans text-[13px] text-ink">Writer couldn't open this window: {state.error}</p>;
  }
  if (state.init.kind === "settings") {
    return <SettingsWindow initialSettings={state.settings} tab={state.init.tab} version={state.init.version} />;
  }
  return <DocumentWindow init={state.init} initialSettings={state.settings} />;
}
