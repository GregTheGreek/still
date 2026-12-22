/** The review layer's way to `writer-ai`: the real Tauri commands and the
 *  `ai` event, or the fake in fake-ai.ts for development before the backend
 *  is wired, and for tests. */

import { ai, onAiEvent, type AiCommands, type AiEvent } from "../platform/commands";

export interface AiBackend {
  commands: AiCommands;
  onEvent(cb: (event: AiEvent) => void): Promise<() => void>;
}

export const tauriBackend: AiBackend = { commands: ai, onEvent: onAiEvent };

/** The fake backend when asked for (VITE_FAKE_AI=1 or `?fake-ai` in the
 *  URL), else the real one. */
export async function defaultBackend(): Promise<AiBackend> {
  const asked = import.meta.env.VITE_FAKE_AI === "1" || new URLSearchParams(location.search).has("fake-ai");
  if (!asked) return tauriBackend;
  const { fakeBackend } = await import("./fake-ai");
  return fakeBackend();
}
