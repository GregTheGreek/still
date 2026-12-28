/** The margin beside the text (ARCHITECTURE.md, section 9): cards level with
 *  their words, stacked clear of each other, the column moved left to make
 *  room while there are cards, and dots at the text's edge when the window
 *  is too narrow for them. */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { EditorView } from "prosemirror-view";
import type { Feedback } from "../platform/commands";
import type { ReviewActions } from "./index";
import { MARGIN_WIDTH, openCard, stackCards, toPlace, type Placed } from "./margin-layout";
import type { PlacedNote } from "./notes-plugin";
import { NoteCard } from "./NoteCard";

/** Between the text and the cards, and between the cards and the window's edge. */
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
export function restingRect(column: HTMLElement): { left: number; right: number } {
  const rect = column.getBoundingClientRect();
  const shown = getComputedStyle(column).transform;
  const x = shown && shown !== "none" ? new DOMMatrixReadOnly(shown).m41 : 0;
  return { left: rect.left - x, right: rect.right - x };
}

export function Margin({ notes, feedback, hot, hidden, view, column, actions }: Props) {
  const visible = hidden ? [] : notes.filter((n) => feedback[n.id]);
  const [mode, setMode] = useState<Mode>("margin");
  const [layout, setLayout] = useState<Placed[]>([]);
  const [opened, setOpened] = useState<string | null>(null);
  const cards = useRef(new Map<string, HTMLElement>());
  /** Each card's whole height, measured while it is drawn whole: a chip is
   *  shorter, and measuring it would un-chip it on the next layout. */
  const heights = useRef(new Map<string, number>());
  const shift = useRef(0);

  // Room for a margin: the column moves left as far as it can; with too
  // little room even then, dots.
  const fit = useCallback(() => {
    if (visible.length === 0) {
      // Only undo its own shift: the research panel sets one too.
      if (shift.current) column.style.transform = "";
      shift.current = 0;
      return;
    }
    const { left, right } = restingRect(column);
    const need = GUTTER + MARGIN_WIDTH + EDGE - (window.innerWidth - right);
    const next = Math.max(0, need);
    const room = left - next >= EDGE;
    shift.current = room ? next : 0;
    column.style.transition = "transform 220ms ease";
    column.style.transform = shift.current ? `translateX(${-shift.current}px)` : "";
    setMode(room ? "margin" : "dots");
  }, [column, visible.length]);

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
    fit();
    measure();
  });

  useEffect(() => {
    const again = () => {
      fit();
      measure();
    };
    const ro = new ResizeObserver(again);
    ro.observe(column);
    window.addEventListener("resize", again);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", again);
    };
  }, [fit, measure, column]);

  useEffect(() => {
    if (!opened) return;
    const close = (e: MouseEvent) => {
      if (!(e.target as Element).closest?.(".review-opened, .review-dot, .review-chip")) setOpened(null);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpened(null);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [opened]);

  if (visible.length === 0) return null;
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
            style={{ left: 10, top: (at.get(n.id)?.top ?? 0) + 7 }}
            onMouseEnter={() => actions.hover(n.id)}
            onMouseLeave={() => actions.hover(null)}
            onClick={() => setOpened(opened === n.id ? null : n.id)}
          />
        ))}
        {openedCards.length > 0 && (
          <div className="review-opened review-card-enter absolute z-30 space-y-2" style={{ top: openedTop + 20, right: -4, width: MARGIN_WIDTH }}>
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
}
