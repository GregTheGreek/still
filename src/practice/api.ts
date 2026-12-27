// Practice's commands and event (ARCHITECTURE.md section 20), kept apart
// from platform/commands.ts so nothing loads them until Practice opens.

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { Plan } from "./plan";

/** The active plan and where the writer is in it, as `practice.json` holds it. */
export interface Practice {
  plan: Plan;
  /** The session last started, from 1. */
  current: number;
  /** Each started session's draft, keyed by session number. */
  drafts: Record<string, string>;
  /** Session numbers marked complete. */
  completed: number[];
}

export interface ImportedCourse {
  path: string;
  name: string;
  text: string;
  /** The file is a page with AI off, so Adapt won't send it. */
  aiOff: boolean;
}

export const practice = {
  get: () => invoke<Practice | null>("practice_get"),
  /** Makes `plan` the active plan; null removes it. Drafts stay in the library. */
  setPlan: (plan: Plan | null) => invoke<Practice | null>("practice_set_plan", { plan }),
  /** The draft for a session, created on first start; returns its path. */
  start: (number: number) => invoke<string>("practice_start", { number }),
  complete: (number: number, done: boolean) => invoke<Practice | null>("practice_complete", { number, done }),
  /** An Open panel for a course file; null if the writer cancels. */
  chooseCourse: () => invoke<ImportedCourse | null>("practice_choose_course"),
  /** A Save panel titled `title` for a finished plan; false if the writer cancels. */
  export: (title: string, name: string, text: string) => invoke<boolean>("practice_export", { title, name, text }),
  /** The model's raw answer to Adapt, which the caller validates. */
  adapt: (course: string, preferences: string, source: string | null) =>
    invoke<string>("practice_adapt", { course, preferences, source }),
};

export function onPracticeChanged(cb: (p: Practice | null) => void): Promise<UnlistenFn> {
  return listen<Practice | null>("practice-changed", (e) => cb(e.payload));
}

/** The session to offer: the current one while its draft is unfinished,
 *  otherwise the first one not yet complete, or null when all are done. */
export function nextSession(p: Practice): number | null {
  const done = new Set(p.completed);
  if (p.drafts[p.current] && !done.has(p.current)) return p.current;
  for (let n = 1; n <= p.plan.sessions.length; n++) if (!done.has(n)) return n;
  return null;
}
