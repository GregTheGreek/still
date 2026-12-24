// Loads the review layer (src/review/) only while AI is on, as a lazy chunk,
// and hands it the window's editor, document and AI menu actions
// (ARCHITECTURE.md sections 3 and 7).

import { useEffect, useRef } from "react";
import type { EditorHandle } from "../editor/editor-handle";
import { aiSettings, type Settings } from "../platform/commands";
import { onMenuAction } from "../platform/events";
import type { MenuAction, ReviewSession } from "../review";

const AI_ACTIONS = new Set<string>(["ai-review", "ai-propose", "ai-research", "ai-toggle-margin", "ai-past-research", "ai-review-activity"]);

export function useReview(
  editor: EditorHandle | null,
  settings: Settings,
  /** `active`: whether this editor's tab is in front; only that tab answers the AI menu. */
  doc: { key: () => string; title: () => string; folder: () => string; active?: () => boolean },
): () => ReviewSession | null {
  const ai = aiSettings(settings.ai);
  const on = ai.enabled;
  const session = useRef<ReviewSession | null>(null);
  const latest = useRef({ doc, ambient: ai.ambient.enabled, research: ai.research.enabled });
  latest.current = { doc, ambient: ai.ambient.enabled, research: ai.research.enabled };

  useEffect(() => {
    if (!editor || editor.view.isDestroyed || !on) return;
    let stopped = false;
    void import("../review").then(async ({ startReview }) => {
      // The editor may be gone by the time the chunk loads.
      if (stopped || editor.view.isDestroyed) return;
      const s = await startReview({
        editor,
        doc: () => latest.current.doc.key(),
        title: () => latest.current.doc.title(),
        libraryFolder: () => latest.current.doc.folder(),
        ambient: latest.current.ambient,
        research: latest.current.research,
      });
      if (stopped) s.stop();
      else session.current = s;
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

  useEffect(() => {
    session.current?.setOptions({ ambient: ai.ambient.enabled, research: ai.research.enabled });
  }, [ai.ambient.enabled, ai.research.enabled]);

  return () => session.current;
}
