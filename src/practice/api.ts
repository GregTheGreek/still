// Practice's commands and event (ARCHITECTURE.md section 20), kept apart
// from platform/commands.ts. The window asks for the active practice only
// once Practice opens or a tab shows a page in the library's Practice folder.

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { Plan } from "./plan";
import type { Review } from "./review";

/** The active plan and where the writer is in it, as `practice.json` holds it. */
export interface Practice {
  plan: Plan;
  /** The session last started, from 1. */
  current: number;
  /** Each started session's draft, keyed by session number. */
  drafts: Record<string, string>;
  /** Session numbers marked complete. */
  completed: number[];
  /** Each session's latest feedback, by session number, until cleared. */
  reviews?: Record<string, Review>;
  /** The one takeaway shown beside later exercises. */
  pinned?: Pinned | null;
}

export interface Pinned {
  /** The session it was pinned from. */
  session: number;
  text: string;
}

/** Exactly what a review or comparison would send, before it is sent. */
export interface FeedbackRequest {
  provider: string;
  model: string;
  instructions: string;
  prompt: string;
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
  /** What `feedback` would send for the same arguments. */
  feedbackRequest: (number: number, text: string, compare: boolean) =>
    invoke<FeedbackRequest>("practice_feedback_request", { number, text, compare }),
  /** The model's raw answer to a review or comparison, which the caller checks. */
  feedback: (number: number, text: string, compare: boolean) => invoke<string>("practice_feedback", { number, text, compare }),
  /** Keeps a session's latest review, or clears it with null. */
  setReview: (number: number, review: Review | null) => invoke<Practice | null>("practice_set_review", { number, review }),
  pin: (pinned: Pinned | null) => invoke<Practice | null>("practice_pin", { pinned }),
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

/** What a window shows above a Practice draft while the writer works on it. */
export interface ShownExercise {
  number: number;
  label: string;
  title: string;
  exercise: string;
  focus?: string;
  reflection: string;
  /** A takeaway pinned in an earlier session. */
  pinned?: string;
  /** Marked complete, so the card starts folded away. */
  complete: boolean;
  /** The earlier session's draft this one builds on, if it has one. */
  revisit?: { title: string; path: string };
}

/** The session whose draft is at `path`, as the card above that draft shows it. */
export function exerciseAt(p: Practice, path: string): ShownExercise | null {
  const key = Object.keys(p.drafts).find((k) => p.drafts[k] === path);
  const number = Number(key);
  const s = key ? p.plan.sessions[number - 1] : undefined;
  if (!s) return null;
  const earlier = s.revisit ? p.drafts[s.revisit] : undefined;
  return {
    number,
    label: `Session ${number} of ${p.plan.sessions.length}`,
    title: s.title,
    exercise: s.exercise,
    focus: s.focus,
    reflection: s.reflection,
    pinned: p.pinned && p.pinned.session < number ? p.pinned.text : undefined,
    complete: p.completed.includes(number),
    revisit: earlier ? { title: p.plan.sessions[s.revisit! - 1].title, path: earlier } : undefined,
  };
}
