// The formatting bar (ARCHITECTURE.md section 2): hidden until the pointer
// comes near the bottom of the window, then it slides up in the status line's
// place and the counts ride above it. It never shows while the writer types.

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Editor } from "../editor/editor-handle";
import { keys } from "../platform/system";

/** How close to the bottom of the window the pointer reveals the bar. */
const REVEAL_PX = 40;
const HIDE_AFTER_MS = 1000;
const BAR_PX = 44;

type FormatState = ReturnType<Editor["formatState"]>;

const HEADINGS = [
  { name: "paragraph", label: "Paragraph", keys: "⌘0" },
  { name: "heading-1", label: "Heading 1", keys: "⌘1" },
  { name: "heading-2", label: "Heading 2", keys: "⌘2" },
  { name: "heading-3", label: "Heading 3", keys: "⌘3" },
];

const TABLE_ACTIONS = [
  { name: "table-add-row", label: "Add Row" },
  { name: "table-add-column", label: "Add Column" },
  { name: "table-delete-row", label: "Delete Row" },
  { name: "table-delete-column", label: "Delete Column" },
  { name: "table-delete", label: "Delete Table" },
];

const TABLE_ICON = <path d="M2.5 3h11v10h-11zM2.5 6.5h11M2.5 9.8h11M8 6.5V13" strokeWidth="1.3" />;

const GROUPS: { name: string; label: string; keys: string; icon: ReactNode }[][] = [
  [
    { name: "bold", label: "Bold", keys: "⌘B", icon: <path d="M5 3h3.8a2.4 2.4 0 0 1 0 4.8H5zm0 4.8h4.3a2.6 2.6 0 0 1 0 5.2H5z" strokeWidth="1.9" /> },
    { name: "italic", label: "Italic", keys: "⌘I", icon: <path d="M7 3h5M4 13h5M9.8 3 6.2 13" /> },
    {
      name: "strike",
      label: "Strikethrough",
      keys: "⇧⌘X",
      icon: <path d="M11 4.6C10.5 3.6 9.4 3 8 3 6.3 3 5 3.9 5 5.2c0 .9.5 1.5 1.4 1.9M2.5 8.2h11M10.5 9.6c.3.4.5.8.5 1.3 0 1.3-1.3 2.1-3 2.1-1.5 0-2.6-.6-3.1-1.6" />,
    },
    { name: "code", label: "Code", keys: "⌘E", icon: <path d="M5.5 4.5 2 8l3.5 3.5m5-7L14 8l-3.5 3.5" /> },
    {
      name: "link",
      label: "Link",
      keys: "⌘K",
      icon: <path d="M6.8 9.2a2.8 2.8 0 0 0 4 0l2-2a2.8 2.8 0 0 0-4-4l-.6.6m.9 3a2.8 2.8 0 0 0-4 0l-2 2a2.8 2.8 0 0 0 4 4l.6-.6" />,
    },
  ],
  [
    {
      name: "bullet-list",
      label: "Bullet list",
      keys: "⇧⌘8",
      icon: (
        <>
          <path d="M6.5 4h7.5M6.5 8h7.5M6.5 12h7.5" />
          <g fill="currentColor" stroke="none">
            <circle cx="3" cy="4" r="1.1" />
            <circle cx="3" cy="8" r="1.1" />
            <circle cx="3" cy="12" r="1.1" />
          </g>
        </>
      ),
    },
    {
      name: "ordered-list",
      label: "Numbered list",
      keys: "⇧⌘7",
      icon: <path d="M2.2 2.8h1.2v3.7M7 4.5h7M7 11.5h7M2 9.4c.2-.5.7-.8 1.2-.8.6 0 1.1.4 1.1 1 0 1-2.3 1.8-2.3 2.9h2.4" strokeWidth="1.3" />,
    },
    {
      name: "task-list",
      label: "Task list",
      keys: "⇧⌘9",
      icon: <path d="M2.5 2.5h4v4h-4zm0 7h4v4h-4zM3.4 4.6l.9.9 1.5-1.9M9 4.5h5M9 11.5h5" strokeWidth="1.3" />,
    },
    { name: "quote", label: "Quote", keys: "⇧⌘.", icon: <path d="M3 3v10M6.5 4.5h7M6.5 8h7M6.5 11.5h5" /> },
  ],
  [
    {
      name: "footnote",
      label: "Insert Footnote",
      keys: "⌥⌘N",
      icon: <path d="M2.5 11.5h7M2.5 8h7M11.5 3.2l1.4-.9v4.2M11 6.5h3" strokeWidth="1.3" />,
    },
  ],
];

const BUTTON =
  "flex h-7 items-center justify-center rounded-md text-ink/70 transition-colors hover:bg-ink/[0.07] hover:text-ink disabled:pointer-events-none disabled:opacity-35";
const ACTIVE = "bg-ink/10 text-ink";
const MENU = "absolute bottom-full left-0 mb-1.5 w-44 rounded-lg border border-ink/10 bg-paper p-1 text-[13px] shadow-lg";
const MENU_ITEM = "flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-ink hover:bg-ink/[0.07]";

/** Shows the bar near the bottom of the window. `children` (the status line)
 *  sits just above it, so the counts stay in view. */
export function FormatBar(props: { editor: Editor | null; typing: boolean; children?: ReactNode }) {
  const { editor, typing } = props;
  const [near, setNear] = useState(false);
  // The open menu: headings, or the table's rows and columns.
  const [menu, setMenu] = useState<"heading" | "table" | null>(null);
  const [state, setState] = useState<FormatState | null>(null);
  const shown = (near || !!menu) && !typing && !!editor;
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const root = useRef<HTMLDivElement>(null);

  // The pointer near the bottom shows the bar; a second after it leaves, the bar hides.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const update = (inZone: boolean) => {
      if (timer) clearTimeout(timer);
      timer = null;
      if (inZone) setNear(true);
      else if (shownRef.current) timer = setTimeout(() => setNear(false), HIDE_AFTER_MS);
      else setNear(false);
    };
    // Once shown, the bar and its heading menu count as near too.
    const move = (e: MouseEvent) =>
      update(
        e.clientY >= window.innerHeight - REVEAL_PX ||
          (shownRef.current && !!root.current?.lastElementChild?.contains(e.target as Node)),
      );
    const leave = () => update(false);
    window.addEventListener("mousemove", move);
    document.documentElement.addEventListener("mouseleave", leave);
    return () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener("mousemove", move);
      document.documentElement.removeEventListener("mouseleave", leave);
    };
  }, []);

  // Typing hides the bar at once, menu and all.
  useEffect(() => {
    if (typing) {
      setNear(false);
      setMenu(null);
    }
  }, [typing]);

  // Follow the selection while the bar shows.
  useEffect(() => {
    if (!shown || !editor || editor.view.isDestroyed) return;
    setState(editor.formatState());
    return editor.onChange(() => setState(editor.formatState()));
  }, [shown, editor]);

  // A menu closes on Escape or a click elsewhere.
  const menuRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const ref = menu === "heading" ? menuRef : tableRef;
    const down = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setMenu(null);
    const key = (e: KeyboardEvent) => e.key === "Escape" && setMenu(null);
    document.addEventListener("mousedown", down);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("mousedown", down);
      document.removeEventListener("keydown", key);
    };
  }, [menu]);

  const run = (name: string) => {
    editor?.format(name);
    setMenu(null);
  };
  const active = (name: string) => !!state?.active.has(name);
  const heading = HEADINGS.find((h) => h.name !== "paragraph" && active(h.name));

  return (
    <div
      ref={root}
      className="relative shrink-0 transition-[height] duration-200 ease-out print:hidden"
      style={{ height: shown ? BAR_PX : 0 }}
    >
      <div className="absolute inset-x-0 bottom-full">{props.children}</div>
      {/* The bar stays inside the window even while hidden, so it never makes the page scroll. */}
      <div
        role="toolbar"
        aria-label="Formatting"
        aria-hidden={!shown}
        inert={!shown}
        // Clicks keep the caret in the text.
        onMouseDown={(e) => e.preventDefault()}
        className={`absolute inset-x-0 bottom-0 flex h-[44px] items-start justify-center font-sans ${shown ? "" : "pointer-events-none"}`}
      >
        <div
          className={`flex items-center gap-0.5 rounded-lg border border-ink/10 bg-paper p-0.5 shadow-sm transition-[transform,opacity] duration-200 ease-out ${
            shown ? "translate-y-0 opacity-100" : "translate-y-2 opacity-0"
          }`}
        >
          <div ref={menuRef} className="relative">
            <Tip label={heading?.label ?? "Heading"} keys={heading?.keys ?? "⌘1–3"} hidden={menu === "heading"}>
              <button
                type="button"
                aria-label="Heading"
                aria-haspopup="menu"
                aria-expanded={menu === "heading"}
                onClick={() => setMenu((m) => (m === "heading" ? null : "heading"))}
                className={`${BUTTON} gap-0.5 px-1.5 ${heading || menu === "heading" ? ACTIVE : ""}`}
              >
                <Icon>
                  <path d="M3 3v10M10.5 3v10M3 8h7.5" />
                </Icon>
                {heading && <span className="text-[11px] font-medium">{heading.name.slice(-1)}</span>}
                <svg width="8" height="5" viewBox="0 0 8 5" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden>
                  <path d="M1 1l3 3 3-3" />
                </svg>
              </button>
            </Tip>
            {menu === "heading" && (
              <div role="menu" className={MENU}>
                {HEADINGS.map((h) => (
                  <button
                    key={h.name}
                    type="button"
                    role="menuitemradio"
                    aria-checked={active(h.name)}
                    onClick={() => run(h.name)}
                    className={MENU_ITEM}
                  >
                    <span className="w-3 text-[11px]">{active(h.name) ? "✓" : ""}</span>
                    <span className="flex-1">{h.label}</span>
                    <span className="text-[12px] text-ink-faint">{keys(h.keys)}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          {GROUPS.map((group, i) => (
            <div key={i} className="flex items-center gap-0.5">
              <div className="mx-1 h-4 w-px bg-ink/10" />
              {group.map((b) => (
                <Tip key={b.name} label={b.label} keys={b.keys}>
                  <button
                    type="button"
                    aria-label={b.label}
                    aria-pressed={active(b.name)}
                    disabled={!!state && !state.available.has(b.name) && !active(b.name)}
                    onClick={() => run(b.name)}
                    className={`${BUTTON} w-7 ${active(b.name) ? ACTIVE : ""}`}
                  >
                    <Icon>{b.icon}</Icon>
                  </button>
                </Tip>
              ))}
            </div>
          ))}
          {/* Outside a table this inserts one; inside, it opens the table's menu. */}
          <div ref={tableRef} className="relative">
            <Tip label={active("table") ? "Table" : "Insert Table"} keys="⌥⌘T" hidden={menu === "table"}>
              <button
                type="button"
                aria-label={active("table") ? "Table" : "Insert Table"}
                aria-haspopup={active("table") ? "menu" : undefined}
                aria-expanded={active("table") ? menu === "table" : undefined}
                disabled={!!state && !state.available.has("table") && !active("table")}
                onClick={() => (active("table") ? setMenu((m) => (m === "table" ? null : "table")) : run("table"))}
                className={`${BUTTON} w-7 ${active("table") ? ACTIVE : ""}`}
              >
                <Icon>{TABLE_ICON}</Icon>
              </button>
            </Tip>
            {menu === "table" && (
              <div role="menu" className={`${MENU} left-auto right-0`}>
                {TABLE_ACTIONS.map((a, i) => (
                  <button key={a.name} type="button" role="menuitem" onClick={() => run(a.name)} className={`${MENU_ITEM} ${i === 2 ? "mt-1" : ""}`}>
                    {a.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function Icon(props: { children: ReactNode }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {props.children}
    </svg>
  );
}

/** A tooltip with the command's name and shortcut, shown after a short hover. */
function Tip(props: { label: string; keys: string; hidden?: boolean; children: ReactNode }) {
  return (
    <div className="group/tip relative">
      {props.children}
      {!props.hidden && (
        <div
          role="tooltip"
          className="pointer-events-none absolute bottom-full left-1/2 mb-2 -translate-x-1/2 whitespace-nowrap rounded-md bg-ink px-2 py-1 text-[12px] text-paper opacity-0 transition-opacity group-hover/tip:opacity-100 group-hover/tip:delay-500"
        >
          {props.label} <span className="opacity-60">{keys(props.keys)}</span>
        </div>
      )}
    </div>
  );
}
