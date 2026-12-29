// The outline (View › Outline, ⌥⌘O): the document's headings in a quiet
// column left of the text, so the writer can jump between sections. It is
// off until the writer turns it on, marks the section the caret is in, and
// fades like the rest of the chrome while the writer types.

import { useEffect, useRef } from "react";
import type { OutlineItem } from "../editor/editor-handle";

export function Outline(props: {
  items: OutlineItem[];
  /** The index of the heading whose section holds the caret, or -1. */
  current: number;
  typing: boolean;
  onJump(pos: number): void;
}) {
  const { items, current } = props;
  const list = useRef<HTMLElement>(null);
  const top = Math.min(...items.map((h) => h.level));

  // A long outline keeps the current heading in view.
  useEffect(() => {
    list.current?.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest" });
  }, [current]);

  return (
    <nav
      ref={list}
      inert={props.typing}
      aria-label="Outline"
      className={`h-full w-full shrink-0 overflow-y-auto pb-32 pl-4 pr-2 pt-12 font-sans text-[12.5px] leading-snug transition-opacity duration-300 ${
        props.typing ? "pointer-events-none opacity-0" : "opacity-100"
      }`}
    >
      {items.length === 0 ? (
        <p className="px-2 text-ink-faint">Headings show up here.</p>
      ) : (
        <ul>
          {items.map((h, i) => (
            <li key={i}>
              <button
                type="button"
                title={h.text}
                aria-current={i === current ? "location" : undefined}
                onClick={() => props.onJump(h.pos)}
                style={{ paddingLeft: `${0.5 + (h.level - top) * 0.75}rem` }}
                className={`block w-full truncate rounded-md py-1 pr-2 text-left hover:bg-ink/[0.07] hover:text-ink ${
                  i === current ? "text-ink" : "text-ink/50"
                }`}
              >
                {h.text}
              </button>
            </li>
          ))}
        </ul>
      )}
    </nav>
  );
}
