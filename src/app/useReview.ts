// Loads the review layer (src/review/) only while AI is on, both in Settings
// and for this page, as a lazy chunk, and hands it the window's editor,
// document and AI menu actions (ARCHITECTURE.md sections 3 and 7).

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { EditorHandle } from "../editor/editor-handle";
import { aiSettings, errorMessage, onPageAi, pageAi, type Settings } from "../platform/commands";
import { onMenuAction } from "../platform/events";
import type { MenuAction, ReviewSession } from "../review";

const AI_ACTIONS = new Set<string>(["ai-review", "ai-propose", "ai-research", "ai-toggle-margin", "ai-past-research", "ai-review-activity"]);
const NO_RESEARCH = { subscribe: () => () => {}, isOpen: () => false };

/** AI for this page, while AI is on in Settings: `on` is null until known. */
export interface PageAi {
  on: boolean | null;
  toggle(): void;
}

export function useReview(
  editor: EditorHandle | null,
  settings: Settings,
  /** `key`: the document's key now; `active`: whether this editor's tab is in front; only that tab answers the AI menu. */
  doc: { key: string; title: () => string; folder: () => string; active?: () => boolean; onPanelOpen?: () => void; practiceOpen?: boolean },
  onError: (message: string) => void,
): { session: () => ReviewSession | null; page: PageAi | null; ui: ReactNode; researchOpen: boolean } {
  const ai = aiSettings(settings.ai);
  const [page, setPage] = useState<{ key: string; on: boolean } | null>(null);
  // A page keeps its setting through a rename or its first save, so the
  // last answer stands until Rust's arrives.
  const pageOn = page?.on ?? null;
  const on = ai.enabled && pageOn === true;
  // The tab's long-lived imperative handle reads the ref. React renders the
  // same session only while its editor is current, and only in the front tab.
  const session = useRef<ReviewSession | null>(null);
  const [model, setModel] = useState<{ editor: EditorHandle; session: ReviewSession } | null>(null);
  const current = on && editor && model?.editor === editor ? model.session : null;
  const research = current?.research ?? NO_RESEARCH;
  const researchOpen = useSyncExternalStore(research.subscribe, research.isOpen);
  const latest = useRef({ doc, ambient: ai.ambient.enabled, research: ai.research.enabled });
  latest.current = { doc, ambient: ai.ambient.enabled, research: ai.research.enabled };

  useEffect(() => {
    // Subscribe first. A page toggle beats a stale initial read.
    let stopped = false;
    let heard = false;
    const unlisten = onPageAi((key, on) => {
      if (stopped || key !== doc.key) return;
      heard = true;
      setPage({ key, on });
    });
    void unlisten.then(async () => {
      if (stopped || heard) return;
      const on = await pageAi.get(doc.key);
      if (!stopped && !heard) setPage({ key: doc.key, on });
    }).catch((e) => !stopped && !heard && onError(errorMessage(e)));
    return () => {
      stopped = true;
      void unlisten.then((un) => un(), () => {});
    };
  }, [doc.key]);

  useEffect(() => {
    if (!editor || editor.view.isDestroyed || !on) return;
    const controller = new AbortController();
    const { signal } = controller;
    void import("../review").then(async ({ startReview }) => {
      // The editor may be gone by the time the chunk loads.
      if (signal.aborted || editor.view.isDestroyed) return;
      const s = await startReview({
        editor,
        signal,
        doc: () => latest.current.doc.key,
        title: () => latest.current.doc.title(),
        libraryFolder: () => latest.current.doc.folder(),
        ambient: latest.current.ambient,
        research: latest.current.research,
        onPanelOpen: () => latest.current.doc.onPanelOpen?.(),
      });
      if (signal.aborted || editor.view.isDestroyed) return s.stop();
      // Options and Practice can change while the backend is loading.
      s.setOptions({ ambient: latest.current.ambient, research: latest.current.research });
      s.setPracticeOpen(!!latest.current.doc.practiceOpen);
      session.current = s;
      setModel({ editor, session: s });
    }).catch((e) => {
      if (!signal.aborted) console.error("The review layer failed to start", e);
    });
    const unlisten = onMenuAction((action) => {
      if (signal.aborted || document.activeElement?.closest("[data-customize]")) return;
      if (AI_ACTIONS.has(action) && (latest.current.doc.active?.() ?? true)) {
        session.current?.action(action as MenuAction);
      }
    });
    return () => {
      controller.abort();
      session.current?.stop();
      session.current = null;
      setModel(null);
      void unlisten.then((un) => un());
    };
  }, [editor, on]);

  useLayoutEffect(() => {
    session.current?.setPracticeOpen(!!doc.practiceOpen);
  }, [doc.practiceOpen]);

  useEffect(() => {
    session.current?.setOptions({ ambient: ai.ambient.enabled, research: ai.research.enabled });
  }, [ai.ambient.enabled, ai.research.enabled]);

  return {
    session: () => session.current,
    ui: current?.ui ?? null,
    researchOpen,
    page: ai.enabled
      ? {
          on: pageOn,
          toggle() {
            if (pageOn === null) return;
            pageAi.set(latest.current.doc.key, !pageOn).catch((e) => onError(errorMessage(e)));
          },
        }
      : null,
  };
}
