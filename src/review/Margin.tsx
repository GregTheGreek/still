/** The margin beside the text (ARCHITECTURE.md, section 9): cards level with
 *  their words, stacked clear of each other, the column moved left to make
 *  room while there are cards, and dots at the text's edge when the page
 *  is too narrow for them. */

import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { EditorView } from "prosemirror-view";
import type { Feedback } from "../platform/commands";
import type { ReviewActions } from "./index";
import { MARGIN_WIDTH, openCard, stackCards, toPlace, type Placed } from "./margin-layout";
import type { PlacedNote } from "./notes-plugin";
import { NoteCard } from "./NoteCard";

/** Between the text and the cards, and between the cards and the page's edge. */
const GUTTER = 40;
const EDGE = 24;

interface Props {
  notes: PlacedNote[];
  feedback: Record<string, Feedback>;
  hot: string | null;
  hidden: boolean;
  view: EditorView;
  column: HTMLElement;
  actions: ReviewActions;
}

type Mode = "margin" | "dots";

/** Where the column stands without its sideways shift. The rect alone shows
 *  where the shift's slide has reached, so take away the shift drawn now. */
function restingRect(column: HTMLElement): { left: number; right: number } {
  const rect = column.getBoundingClientRect();
  const shown = getComputedStyle(column).transform;
  const x = shown && shown !== "none" ? new DOMMatrixReadOnly(shown).m41 : 0;
  return { left: rect.left - x, right: rect.right - x };
}

export const Margin = memo(function Margin({ notes, feedback, hot, hidden, view, column, actions }: Props) {
  const visible = useMemo(() => (hidden ? [] : notes.filter((n) => feedback[n.id])), [hidden, notes, feedback]);
  const showing = visible.length > 0;
  const scroller = column.closest(".page-scroller") ?? column.parentElement ?? column;
  const [mode, setMode] = useState<Mode>("margin");
  const [layout, setLayout] = useState<Placed[]>([]);
  const [opened, setOpened] = useState<string | null>(null);
  const cards = useRef(new Map<string, HTMLElement>());
  /** Each card's whole height, measured while it is drawn whole: a chip is
   *  shorter, and measuring it would un-chip it on the next layout. */
  const heights = useRef(new Map<string, number>());

  // The column belongs to the editor; restore it when the margin hides or
  // the tab leaves the front, not just when the whole session ends.
  useLayoutEffect(() => {
    if (!showing) return;
    const { position, transition, transform } = column.style;
    if (getComputedStyle(column).position === "static") column.style.position = "relative";
    column.style.transition = "transform 220ms ease";
    return () => {
      Object.assign(column.style, { position, transition, transform });
    };
  }, [column, showing]);

  // Only the page's own gutters are available. A docked panel or outline
  // can take room on either side without changing the window's width.
  const fit = useCallback(() => {
    const page = scroller.getBoundingClientRect();
    const { left, right } = restingRect(column);
    const shift = Math.max(0, right + GUTTER + MARGIN_WIDTH + EDGE - page.right);
    const room = left - shift >= page.left + EDGE;
    column.style.transform = room && shift ? `translateX(${-shift}px)` : "";
    setMode(room ? "margin" : "dots");
  }, [column, scroller]);

  // Each card's passage, measured where the text is now.
  const measure = useCallback(() => {
    const top0 = column.getBoundingClientRect().top;
    const placed = visible.flatMap((n) => {
      if (n.from > view.state.doc.content.size) return [];
      const top = view.coordsAtPos(n.from).top - top0;
      return [toPlace(n.id, top, view.state.doc.resolve(n.from).index(0))];
    });
    for (const [key, el] of cards.current)
      if (!el.parentElement?.classList.contains("review-chip")) heights.current.set(key, el.scrollHeight);
    if (mode === "margin") {
      const heightOf = (key: string) => heights.current.get(key) ?? 80;
      stackCards(placed, heightOf);
      if (opened) openCard(placed, opened, heightOf);
    }
    setLayout((prev) =>
      prev.length === placed.length &&
      prev.every(
        (p, i) =>
          p.key === placed[i].key &&
          p.top === placed[i].top &&
          p.cut === placed[i].cut &&
          p.chip === placed[i].chip &&
          p.group === placed[i].group &&
          p.open === placed[i].open,
      )
        ? prev
        : placed,
    );
  }, [column, view, visible, mode, opened]);

  useLayoutEffect(() => {
    if (!showing) return;
    fit();
    measure();
  });

  useLayoutEffect(() => {
    if (!showing) return;
    const again = () => {
      fit();
      measure();
    };
    const ro = new ResizeObserver(again);
    ro.observe(view.dom);
    ro.observe(column);
    ro.observe(scroller);
    window.addEventListener("resize", again);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", again);
    };
  }, [fit, measure, view, column, scroller, showing]);

  useLayoutEffect(() => {
    if (!opened || !showing) return;
    const close = (e: MouseEvent) => {
      if (!(e.target as Element).closest?.(".review-opened, .review-dot, .review-chip")) setOpened(null);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing) return;
      const target = e.target instanceof Element ? e.target : document.activeElement;
      if (!target?.closest("[data-customize]")) setOpened(null);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [opened, showing]);

  if (!showing) return null;
  const at = new Map(layout.map((p) => [p.key, p]));

  const card = (n: PlacedNote, p: Placed | undefined, cut: number | null, chip: boolean) => (
    <NoteCard
      feedback={feedback[n.id]}
      changed={n.changed}
      hot={hot === n.id}
      cut={cut}
      chip={chip}
      actions={actions}
      onOpen={() => setOpened(p?.group ?? n.id)}
    />
  );

  if (mode === "dots") {
    // A dot opens its card beside it, over the text.
    const openedCards = opened ? visible.filter((n) => n.id === opened) : [];
    const openedTop = opened ? (at.get(opened)?.top ?? 0) : 0;
    return (
      <div aria-label="AI feedback">
        {visible.map((n) => (
          <button
            key={n.id}
            type="button"
            aria-label={`Open note: ${feedback[n.id].comment}`}
            className="review-dot absolute h-2.5 w-2.5 rounded-full bg-[var(--review-accent)] opacity-70 hover:opacity-100"
            style={{ right: 10, top: (at.get(n.id)?.top ?? 0) + 7 }}
            onMouseEnter={() => actions.hover(n.id)}
            onMouseLeave={() => actions.hover(null)}
            onClick={() => setOpened(opened === n.id ? null : n.id)}
          />
        ))}
        {openedCards.length > 0 && (
          <div className="review-opened review-card-enter absolute z-30 space-y-2" style={{ top: openedTop + 20, right: 4, width: MARGIN_WIDTH }}>
            {openedCards.map((n) => (
              <div key={n.id} className="shadow-xl">{card(n, at.get(n.id), null, false)}</div>
            ))}
          </div>
        )}
      </div>
    );
  }

  const seenGroups = new Set<string>();
  return (
    <div aria-label="AI feedback">
      {visible.map((n) => {
        const p = at.get(n.id);
        if (p?.group) {
          // A group shows once, as "3 notes".
          if (seenGroups.has(p.group)) return null;
          seenGroups.add(p.group);
          const count = layout.filter((q) => q.group === p.group).length;
          return (
            <button
              key={`g-${p.group}`}
              type="button"
              className="review-chip review-card absolute rounded-lg border border-[var(--review-line)] bg-[var(--review-card)] px-3 text-left font-sans text-[12px] text-ink-faint hover:text-ink"
              style={{ left: GUTTER, top: p.top, width: MARGIN_WIDTH, height: 38 }}
              onClick={() => setOpened(opened === p.group ? null : p.group)}
            >
              {count} notes
            </button>
          );
        }
        return (
          <div
            key={n.id}
            ref={(el) => {
              if (el) cards.current.set(n.id, el.firstElementChild as HTMLElement);
              else cards.current.delete(n.id);
            }}
            className={`review-card review-card-enter absolute ${p?.chip ? "review-chip" : ""} ${p?.cut != null ? "cursor-pointer" : ""} ${p?.open ? "review-opened z-10" : ""}`}
            style={{ left: GUTTER, top: p?.top ?? 0, width: MARGIN_WIDTH, visibility: p ? "visible" : "hidden" }}
          >
            {card(n, p, p?.cut ?? null, p?.chip ?? false)}
          </div>
        );
      })}
    </div>
  );
});
