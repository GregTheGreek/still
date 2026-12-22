// Settings › AI (ARCHITECTURE.md sections 6, 11 and 13), shown in the
// Settings window's tab bar with the same TabProps as the other tabs.
import { useEffect, useState } from "react";
import { ai, aiSettings, type AiCommands } from "../../platform/commands";
import { AiSettings } from "./AiSettings";
import type { TabProps } from "./SettingsWindow";

/** The fake AI backend in development (VITE_FAKE_AI=1), else the real commands. */
function useCommands(): AiCommands | null {
  const fake = import.meta.env.VITE_FAKE_AI === "1";
  const [commands, setCommands] = useState<AiCommands | null>(fake ? null : ai);
  useEffect(() => {
    if (fake) void import("../../review/fake-ai").then((m) => setCommands(m.fakeBackend().commands));
  }, [fake]);
  return commands;
}

export function AiTab({ settings, update }: TabProps) {
  const commands = useCommands();
  if (!commands) return null;
  return <AiSettings ai={aiSettings(settings.ai)} commands={commands} onChange={(patch) => void update({ ai: patch })} />;
}
