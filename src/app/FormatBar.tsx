// The formatting bar (ARCHITECTURE.md section 2). By default it slides up
// when the pointer nears the bottom of the window. The status line rides
// above it, even when the commands wrap to another row.

import {
  useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
  type KeyboardEvent as ReactKeyEvent, type ReactNode,
} from "react";
import type { Editor } from "../editor/editor-handle";
import { keys } from "../platform/system";
import { DEFAULT_TOOLBAR, TOOLBAR_LABELS, type ToolbarItem } from "../workspace/toolbar";

const REVEAL_PX = 40;
const HIDE_AFTER_MS = 1000;

type FormatState = ReturnType<Editor["formatState"]>;
type MenuName = "heading" | "table";
type Action = { name: string; label: string; keys?: string };

const MENUS: Record<MenuName, Action[]> = {
  heading: [
    { name: "paragraph", label: "Paragraph", keys: "⌘0" },
    { name: "heading-1", label: "Heading 1", keys: "⌘1" },
    { name: "heading-2", label: "Heading 2", keys: "⌘2" },
    { name: "heading-3", label: "Heading 3", keys: "⌘3" },
  ],
  table: [
    { name: "table-add-row", label: "Add Row" },
    { name: "table-add-column", label: "Add Column" },
    { name: "table-delete-row", label: "Delete Row" },
    { name: "table-delete-column", label: "Delete Column" },
    { name: "table-delete", label: "Delete Table" },
  ],
};

// Groups only draw dividers; the workspace decides the order of every button.
type Command = { group: "heading" | "inline" | "block" | "insert"; keys: string; icon: ReactNode };
const COMMANDS: Record<ToolbarItem, Command> = {
  heading: { group: "heading", keys: "⌘1–3", icon: <path d="M3 3v10M10.5 3v10M3 8h7.5" /> },
  bold: {
    group: "inline",
    keys: "⌘B",
    icon: <path d="M5 3h3.8a2.4 2.4 0 0 1 0 4.8H5zm0 4.8h4.3a2.6 2.6 0 0 1 0 5.2H5z" strokeWidth="1.9" />,
  },
  italic: { group: "inline", keys: "⌘I", icon: <path d="M7 3h5M4 13h5M9.8 3 6.2 13" /> },
  strike: {
    group: "inline",
    keys: "⇧⌘X",
    icon: <path d="M11 4.6C10.5 3.6 9.4 3 8 3 6.3 3 5 3.9 5 5.2c0 .9.5 1.5 1.4 1.9M2.5 8.2h11M10.5 9.6c.3.4.5.8.5 1.3 0 1.3-1.3 2.1-3 2.1-1.5 0-2.6-.6-3.1-1.6" />,
  },
  code: { group: "inline", keys: "⌘E", icon: <path d="M5.5 4.5 2 8l3.5 3.5m5-7L14 8l-3.5 3.5" /> },
  link: {
    group: "inline",
    keys: "⌘K",
    icon: <path d="M6.8 9.2a2.8 2.8 0 0 0 4 0l2-2a2.8 2.8 0 0 0-4-4l-.6.6m.9 3a2.8 2.8 0 0 0-4 0l-2 2a2.8 2.8 0 0 0 4 4l.6-.6" />,
  },
  "bullet-list": {
    group: "block",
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
  "ordered-list": {
    group: "block",
    keys: "⇧⌘7",
    icon: <path d="M2.2 2.8h1.2v3.7M7 4.5h7M7 11.5h7M2 9.4c.2-.5.7-.8 1.2-.8.6 0 1.1.4 1.1 1 0 1-2.3 1.8-2.3 2.9h2.4" strokeWidth="1.3" />,
  },
  "task-list": {
    group: "block",
    keys: "⇧⌘9",
    icon: <path d="M2.5 2.5h4v4h-4zm0 7h4v4h-4zM3.4 4.6l.9.9 1.5-1.9M9 4.5h5M9 11.5h5" strokeWidth="1.3" />,
  },
  quote: { group: "block", keys: "⇧⌘.", icon: <path d="M3 3v10M6.5 4.5h7M6.5 8h7M6.5 11.5h5" /> },
  footnote: {
    group: "insert",
    keys: "⌥⌘N",
    icon: <path d="M2.5 11.5h7M2.5 8h7M11.5 3.2l1.4-.9v4.2M11 6.5h3" strokeWidth="1.3" />,
  },
  table: { group: "insert", keys: "⌥⌘T", icon: <path d="M2.5 3h11v10h-11zM2.5 6.5h11M2.5 9.8h11M8 6.5V13" strokeWidth="1.3" /> },
};

function command(name: ToolbarItem, state?: FormatState) {
  const heading = name === "heading" ? MENUS.heading.find((h) => h.name !== "paragraph" && state?.active.has(h.name)) : undefined;
  const selected = !!heading || !!state?.active.has(name);
  // Outside a table this button inserts one. Inside it edits rows and columns.
  const menu: MenuName | null = name === "heading" || (name === "table" && selected) ? name : null;
  const label = name === "table" && !selected ? "Insert Table" : TOOLBAR_LABELS[name];
  const disabled = !!state && (menu ? !MENUS[menu].some((a) => state.available.has(a.name)) : !selected && !state.available.has(name));
  return { ...COMMANDS[name], name, label, selected, disabled, heading, menu };
}

const BUTTON =
  "flex h-7 items-center justify-center rounded-md text-ink/70 transition-colors hover:bg-ink/[0.07] hover:text-ink focus-visible:outline-2 focus-visible:outline-ink disabled:pointer-events-none disabled:opacity-35";
const ACTIVE = "bg-ink/10 text-ink";
const MENU =
  "absolute bottom-full left-1/2 z-10 mb-1.5 max-h-[50vh] w-44 max-w-[calc(100cqw-0.5rem)] -translate-x-1/2 overflow-y-auto rounded-lg border border-ink/10 bg-paper p-1 text-[13px] shadow-lg @2xl:translate-x-0";
const MENU_ITEM =
  "flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-ink hover:bg-ink/[0.07] focus-visible:bg-ink/10 disabled:opacity-35";

const noSubscription = () => () => {};

/** A pinned bar may be mounted before the file loads. Follow the view's state
 *  on reloads as well as transactions, and do neither for a hidden bar. */
function useFormatState(editor: Editor | null) {
  const snapshot = useSyncExternalStore(editor?.onChange ?? noSubscription, () => editor?.view.state);
  return useMemo(() => editor?.formatState(), [editor, snapshot]);
}

interface FormatBarProps {
  editor: Editor | null;
  typing: boolean;
  children?: ReactNode;
  items?: ToolbarItem[];
  mode?: "hidden" | "hover" | "pinned";
  /** Keep a hover bar in view while editing the workspace. */
  preview?: boolean;
  /** Background tabs stay mounted but should not react to the pointer. */
  active?: boolean;
}

export function FormatBar(props: FormatBarProps) {
  const { editor, typing, items = DEFAULT_TOOLBAR, mode = "hover", preview = false, active = true } = props;
  const names = [...new Set(items)].filter((name) => Object.hasOwn(COMMANDS, name));
  const enabled = active && mode !== "hidden" && names.length > 0 && !!editor && !editor.view.isDestroyed;
  const hover = enabled && mode === "hover" && !preview && !typing;
  const [near, setNear] = useState(false);
  const [menu, setMenu] = useState<MenuName | null>(null);
  const [focused, setFocused] = useState<ToolbarItem | null>(null);
  const shown = enabled && (mode === "pinned" || preview || (!typing && (near || !!menu || !!focused)));
  const toolbar = useRef<HTMLDivElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const tipId = useId();
  const state = useFormatState(shown ? editor : null);
  const buttons = enabled ? names.map((name) => command(name, state)) : [];
  const tabStop = buttons.find((b) => b.name === focused && !b.disabled) ?? buttons.find((b) => !b.disabled);
  const open = shown && buttons.some((b) => b.menu === menu && !b.disabled) ? menu : null;

  // Once shown, the bar and its menu count as near too. Moving away needn't
  // steal the bar from someone using the keyboard.
  useEffect(() => {
    if (!hover) {
      setNear(false);
      return;
    }
    let inside = false;
    let timer: ReturnType<typeof setTimeout>;
    const leave = () => {
      if (!inside) return;
      inside = false;
      timer = setTimeout(() => setNear(false), HIDE_AFTER_MS);
    };
    const move = (e: MouseEvent) => {
      const overBar = e.target instanceof Node && toolbar.current?.contains(e.target);
      if (!overBar && e.clientY < window.innerHeight - REVEAL_PX) return leave();
      if (inside) return;
      inside = true;
      clearTimeout(timer);
      setNear(true);
    };
    window.addEventListener("mousemove", move);
    document.documentElement.addEventListener("mouseleave", leave);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("mousemove", move);
      document.documentElement.removeEventListener("mouseleave", leave);
    };
  }, [hover]);

  // A workspace edit can remove the focused button; a selection change can
  // turn an open table menu back into an insert command. Don't reopen either.
  useLayoutEffect(() => {
    if (menu && !open) setMenu(null);
    if (focused && (!shown || !toolbar.current?.contains(document.activeElement))) setFocused(null);
  });
  useEffect(() => {
    if (typing) setMenu(null);
  }, [typing]);

  useLayoutEffect(() => {
    const owner = popup.current;
    if (!open || !owner) return;
    const trigger = owner.querySelector("button")!;
    // A pointer click leaves the caret in the page; keyboard activation moves
    // into the menu and Escape returns to its button.
    if (trigger === document.activeElement) owner.querySelector<HTMLButtonElement>('[role="menu"] button:not(:disabled)')?.focus();
    const outside = (e: Event) => {
      if (!owner.contains(e.target as Node)) setMenu(null);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (owner.contains(document.activeElement)) trigger.focus();
      setMenu(null);
    };
    document.addEventListener("mousedown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("mousedown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  const run = (name: string) => {
    if (shown && editor && !editor.view.isDestroyed) editor.format(name);
    setMenu(null);
  };

  return (
    <div
      data-workspace-footer=""
      className={`relative grid shrink-0 grid-cols-1 transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none print:hidden ${
        shown ? "grid-rows-[1fr]" : "grid-rows-[0fr]"
      }`}
    >
      <div className="absolute inset-x-0 bottom-full">{props.children}</div>
      {enabled && (
        <div
          ref={toolbar}
          role="toolbar"
          aria-label="Formatting"
          aria-hidden={!shown}
          inert={!shown}
          onMouseDown={(e) => e.preventDefault()}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) {
              setFocused(null);
              setMenu(null);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape" && !open) editor.focus();
            else navigate(e);
          }}
          className={`@container flex min-h-0 items-end justify-center px-1 font-sans ${shown ? "" : "pointer-events-none"}`}
        >
          {/* Wrap rather than scroll: overflow would clip the popups. In small
              panes anchor them to the whole bar instead of the edge buttons. */}
          <div
            className={`relative mb-2.5 flex max-w-full flex-wrap items-center justify-center gap-0.5 rounded-lg border border-ink/10 bg-paper p-0.5 shadow-sm transition-[translate,opacity] duration-200 ease-out motion-reduce:transition-none ${
              shown ? "translate-y-0 opacity-100" : "translate-y-2 opacity-0"
            }`}
          >
            {buttons.map((b, i) => {
              const expanded = open === b.name;
              return (
                <div key={b.name} className="flex shrink-0 items-center gap-0.5">
                  {i > 0 && buttons[i - 1].group !== b.group && <div className="mx-1 hidden h-4 w-px bg-ink/10 @lg:block" />}
                  <div ref={expanded ? popup : null} className="group/tip @2xl:relative" onFocus={() => setFocused(b.name)}>
                    <button
                      type="button"
                      data-command={b.name}
                      tabIndex={b === tabStop ? 0 : -1}
                      aria-label={b.label}
                      aria-describedby={open ? undefined : `${tipId}-${b.name}`}
                      aria-haspopup={b.menu ? "menu" : undefined}
                      aria-expanded={b.menu ? expanded : undefined}
                      aria-pressed={b.group === "inline" || b.group === "block" ? b.selected : undefined}
                      disabled={b.disabled}
                      onClick={() => (b.menu ? setMenu(expanded ? null : b.menu) : run(b.name))}
                      className={`${BUTTON} ${b.name === "heading" ? "gap-0.5 px-1.5" : "w-6 @sm:w-7"} ${b.selected || expanded ? ACTIVE : ""}`}
                    >
                      <Icon>{b.icon}</Icon>
                      {b.heading && <span className="text-[11px] font-medium">{b.heading.name.slice(-1)}</span>}
                      {b.name === "heading" && (
                        <svg width="8" height="5" viewBox="0 0 8 5" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden>
                          <path d="M1 1l3 3 3-3" />
                        </svg>
                      )}
                    </button>
                    {!open && (
                      <div
                        id={`${tipId}-${b.name}`}
                        role="tooltip"
                        className="pointer-events-none absolute bottom-full left-1/2 mb-2 w-max max-w-[calc(100cqw-0.5rem)] -translate-x-1/2 rounded-md bg-ink px-2 py-1 text-[12px] text-paper opacity-0 transition-opacity group-focus-within/tip:opacity-100 group-hover/tip:opacity-100 group-hover/tip:delay-500"
                      >
                        {b.heading?.label ?? b.label} <span className="opacity-60">{keys(b.heading?.keys ?? b.keys)}</span>
                      </div>
                    )}
                    {expanded && state && <CommandMenu name={open} state={state} alignEnd={i >= buttons.length / 2} run={run} />}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

function CommandMenu(props: { name: MenuName; state: FormatState; alignEnd: boolean; run(name: string): void }) {
  const { name, state, alignEnd, run } = props;
  const radio = name === "heading";
  return (
    <div
      role="menu"
      aria-label={TOOLBAR_LABELS[name]}
      className={`${MENU} ${alignEnd ? "@2xl:left-auto @2xl:right-0" : "@2xl:left-0"}`}
    >
      {MENUS[name].map((action) => {
        const checked = state.active.has(action.name);
        return (
          <button
            key={action.name}
            type="button"
            tabIndex={-1}
            role={radio ? "menuitemradio" : "menuitem"}
            aria-checked={radio ? checked : undefined}
            disabled={!checked && !state.available.has(action.name)}
            onClick={() => run(action.name)}
            className={`${MENU_ITEM} ${action.name === "table-delete-row" ? "mt-1" : ""}`}
          >
            {radio && <span className="w-3 text-[11px]" aria-hidden>{checked ? "✓" : ""}</span>}
            <span className="flex-1">{action.label}</span>
            {action.keys && <span className="hidden text-[12px] text-ink-faint @xs:inline">{keys(action.keys)}</span>}
          </button>
        );
      })}
    </div>
  );
}

/** One tab stop for the toolbar. Arrows skip disabled commands and wrap. */
function navigate(e: ReactKeyEvent<HTMLDivElement>) {
  const target = e.target as HTMLButtonElement;
  const menu = target.closest('[role="menu"]');
  if (!menu && e.key === "ArrowDown" && target.hasAttribute("aria-haspopup")) {
    e.preventDefault();
    target.click();
    return;
  }
  const previous = menu ? "ArrowUp" : "ArrowLeft";
  const next = menu ? "ArrowDown" : "ArrowRight";
  if (![previous, next, "Home", "End"].includes(e.key)) return;
  e.preventDefault();
  const choices = menu ? "button:not(:disabled)" : "button[data-command]:not(:disabled)";
  const buttons = [...(menu ?? e.currentTarget).querySelectorAll<HTMLButtonElement>(choices)];
  const index = buttons.indexOf(target) + (e.key === previous ? -1 : 1);
  const at = e.key === "Home" ? 0 : e.key === "End" ? buttons.length - 1 : (index + buttons.length) % buttons.length;
  buttons[at]?.focus();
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
