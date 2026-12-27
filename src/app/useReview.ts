// Loads the review layer (src/review/) only while AI is on, both in Settings
// and for this page, as a lazy chunk, and hands it the window's editor,
// document and AI menu actions (ARCHITECTURE.md sections 3 and 7).

import { useEffect, useRef, useState } from "react";
import type { EditorHandle } from "../editor/editor-handle";
import { aiSettings, errorMessage, onPageAi, pageAi, type Settings } from "../platform/commands";
import { onMenuAction } from "../platform/events";
import type { MenuAction, PracticeMargin, ReviewSession } from "../review";

const AI_ACTIONS = new Set<string>(["ai-review", "ai-propose", "ai-research", "ai-toggle-margin", "ai-past-research", "ai-review-activity"]);

/** AI for this page, while AI is on in Settings: `on` is null until known. */
export interface PageAi {
  on: boolean | null;
  toggle(): void;
}

export function useReview(
  editor: EditorHandle | null,
  settings: Settings,
  /** `key`: the document's key now; `active`: whether this editor's tab is in front; only that tab answers the AI menu. */
  doc: { key: string; title: () => string; folder: () => string; active?: () => boolean; onPanelOpen?: () => void; practice?: PracticeMargin | null; practiceOpen?: boolean },
  onError: (message: string) => void,
): { session: () => ReviewSession | null; page: PageAi | null } {
  const ai = aiSettings(settings.ai);
  const [page, setPage] = useState<{ key: string; on: boolean } | null>(null);
  // A page keeps its setting through a rename or its first save, so the
  // last answer stands until Rust's arrives.
  const pageOn = page?.on ?? null;
  const on = ai.enabled && pageOn === true;
  const session = useRef<ReviewSession | null>(null);
  const latest = useRef({ doc, ambient: ai.ambient.enabled, research: ai.research.enabled });
  latest.current = { doc, ambient: ai.ambient.enabled, research: ai.research.enabled };

  useEffect(() => {
    let current = true;
    pageAi.get(doc.key).then(
      (on) => current && setPage({ key: doc.key, on }),
      (e) => onError(errorMessage(e)),
    );
    const unlisten = onPageAi((key, on) => key === latest.current.doc.key && setPage({ key, on }));
    return () => {
      current = false;
      void unlisten.then((un) => un());
    };
  }, [doc.key]);

  useEffect(() => {
    if (!editor || editor.view.isDestroyed || !on) return;
    let stopped = false;
    void import("../review").then(async ({ startReview }) => {
      // The editor may be gone by the time the chunk loads.
      if (stopped || editor.view.isDestroyed) return;
      const s = await startReview({
        editor,
        doc: () => latest.current.doc.key,
        title: () => latest.current.doc.title(),
        libraryFolder: () => latest.current.doc.folder(),
        ambient: latest.current.ambient,
        research: latest.current.research,
        onPanelOpen: () => latest.current.doc.onPanelOpen?.(),
      });
      if (stopped) s.stop();
      else {
        session.current = s;
        if (latest.current.doc.practice) s.setPractice(latest.current.doc.practice);
        s.setPracticeOpen(!!latest.current.doc.practiceOpen);
      }
    }).catch((e) => console.error("The review layer failed to start", e));
    const unlisten = onMenuAction((action) => {
      if (AI_ACTIONS.has(action) && (latest.current.doc.active?.() ?? true)) {
        session.current?.action(action as MenuAction);
      }
    });
    return () => {
      stopped = true;
      session.current?.stop();
      session.current = null;
      void unlisten.then((un) => un());
    };
  }, [editor, on]);

  // A new or changed Practice review for this draft.
  useEffect(() => {
    session.current?.setPractice(latest.current.doc.practice ?? null);
  }, [doc.practice?.review]);

  useEffect(() => {
    session.current?.setPracticeOpen(!!doc.practiceOpen);
  }, [doc.practiceOpen]);

  useEffect(() => {
    session.current?.setOptions({ ambient: ai.ambient.enabled, research: ai.research.enabled });
  }, [ai.ambient.enabled, ai.research.enabled]);

  return {
    session: () => session.current,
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
