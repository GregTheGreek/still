// Find and replace in the open document (Edit › Find). A small panel in the
// top-right corner, shown only after ⌘F or ⌥⌘F; it fades like the rest of
// the chrome while the writer types in the document. Matching itself lives
// in src/editor/find.ts.

import { useEffect, useRef, useState } from "react";
import type { Editor } from "../editor/editor-handle";
import type { FindOptions } from "../editor/find";
import { settings } from "../platform/commands";
import { keys as keyNames, modKey } from "../platform/system";

export type FindAction = "find" | "find-replace" | "find-next" | "find-previous";

/** What the bar was last asked to do; `nonce` makes a repeat count. */
export interface FindRequest {
  action: FindAction;
  nonce: number;
}

const FIELD =
  "w-44 min-w-0 rounded-md bg-ink/5 px-2 py-1 text-ink outline-none placeholder:text-ink-faint focus:ring-1 focus:ring-ink/20";
const ICON = "flex h-6 w-6 items-center justify-center rounded-md text-ink/60 hover:bg-ink/[0.07] hover:text-ink disabled:opacity-35";
const TEXT_BUTTON = "rounded-md px-2 py-0.5 text-ink/80 hover:bg-ink/[0.07] hover:text-ink disabled:opacity-35";

export function FindBar(props: {
  editor: Editor | null;
  request: FindRequest | null;
  typing: boolean;
  /** Match Case and Whole Word, from settings, so every tab and the next launch share them. */
  options: FindOptions;
}) {
  const { editor, request, options } = props;
  const [open, setOpen] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [query, setQuery] = useState("");
  const [replacement, setReplacement] = useState("");
  const [status, setStatus] = useState({ count: 0, current: -1 });
  const [replaced, setReplaced] = useState<number | null>(null);
  const findField = useRef<HTMLInputElement>(null);
  const replaceField = useRef<HTMLInputElement>(null);
  // After a replace, ⌘Z in the bar undoes it in the document, until the
  // writer types in a field again; a button has no undo of its own.
  const undoesDocument = useRef(false);
  const live = useRef({ open, query, options });
  live.current = { open, query, options };

  // The count follows the document and the selection.
  useEffect(() => {
    if (!editor) return;
    return editor.onChange((tr) => {
      // "Replaced 18" holds until the document changes again.
      if (tr.docChanged) setReplaced(null);
      const s = editor.findStatus();
      setStatus({ count: s.count, current: s.current });
    });
  }, [editor]);

  const search = (q: string) => {
    undoesDocument.current = false;
    setQuery(q);
    setReplaced(null);
    editor?.find(q, live.current.options);
  };

  // The toggle, here or in another tab or window, searches again.
  useEffect(() => {
    const { open, query } = live.current;
    if (open && query) editor?.find(query, options);
  }, [options.matchCase, options.wholeWord, editor]);

  const close = () => {
    setOpen(false);
    editor?.find("");
    // The match found stays selected, as in other Mac apps.
    editor?.focus();
  };

  // Escape in the document closes the bar too.
  useEffect(() => {
    if (!open || !editor) return;
    const dom = editor.view.dom;
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    dom.addEventListener("keydown", esc);
    return () => dom.removeEventListener("keydown", esc);
  }, [open, editor]);

  // Menu commands: ⌘F, ⌥⌘F, ⌘G and ⇧⌘G.
  useEffect(() => {
    if (!request || !editor) return;
    const { open, query, options } = live.current;
    if (request.action === "find-next" || request.action === "find-previous") {
      if (open && query) return editor.findNext(request.action === "find-previous");
      // Nothing to look for yet: ⌘G opens the bar, or reopens it with the last query.
      setOpen(true);
      if (query) editor.find(query, options);
      requestAnimationFrame(() => {
        if (!document.activeElement?.closest("[data-customize]")) findField.current?.select();
      });
      return;
    }
    // A short selection on one line becomes the query, as ⌘E does elsewhere on the Mac.
    const selected = editor.selectedText();
    const status = editor.findStatus();
    if (selected && selected.length <= 200 && !/\n/.test(selected) && status.current < 0) search(selected);
    else if (!open && query) editor.find(query, options);
    setOpen(true);
    if (request.action === "find-replace") setReplacing(true);
    requestAnimationFrame(() => {
      if (document.activeElement?.closest("[data-customize]")) return;
      const field = request.action === "find-replace" && (selected || query) ? replaceField : findField;
      field.current?.focus();
      field.current?.select();
    });
    // Only a new request runs this; the rest is read through `live`.
  }, [request]);

  if (!open) return null;

  const label = !query
    ? ""
    : replaced !== null
      ? `Replaced ${replaced}`
      : status.count === 0
        ? "No matches"
        : status.current >= 0
          ? `${status.current + 1} of ${status.count}`
          : `${status.count} ${status.count === 1 ? "match" : "matches"}`;

  const replace = () => {
    undoesDocument.current = true;
    editor?.replace(replacement);
  };

  const keys = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    } else if (modKey(e) && e.key.toLowerCase() === "z" && undoesDocument.current) {
      // Handled here, the menu's Undo doesn't also run.
      e.preventDefault();
      if (e.shiftKey) editor?.redo();
      else editor?.undo();
    }
  };

  return (
    <div
      role="search"
      aria-label="Find in document"
      onKeyDown={keys}
      className={`absolute right-2 top-11 z-20 flex max-w-[calc(100%-1rem)] flex-col gap-1.5 rounded-lg border border-ink/10 bg-paper p-1.5 font-sans text-[12px] shadow-md transition-opacity duration-300 ${
        props.typing ? "pointer-events-none opacity-0" : "opacity-100"
      }`}
    >
      <div className="flex items-center gap-1">
        <button
          type="button"
          aria-label={replacing ? "Hide replace" : "Show replace"}
          aria-expanded={replacing}
          title={replacing ? "Hide Replace" : keyNames("Replace (⌥⌘F)")}
          onClick={() => setReplacing((v) => !v)}
          className={ICON}
        >
          <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden className={`transition-transform ${replacing ? "rotate-90" : ""}`}>
            <path d="M2.5 1 5.5 4l-3 3" fill="none" stroke="currentColor" strokeWidth="1.2" />
          </svg>
        </button>
        <input
          ref={findField}
          aria-label="Find"
          placeholder="Find"
          spellCheck={false}
          value={query}
          onChange={(e) => search(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              setReplaced(null);
              editor?.findNext(e.shiftKey);
            }
          }}
          className={FIELD}
        />
        <button
          type="button"
          aria-label="Match case"
          aria-pressed={options.matchCase}
          title="Match Case"
          onClick={() => void settings.set({ find: { matchCase: !options.matchCase } }).catch(() => {})}
          className={`${ICON} w-7 text-[11px] font-medium ${options.matchCase ? "bg-ink/10 text-ink" : ""}`}
        >
          Aa
        </button>
        <button
          type="button"
          aria-label="Whole word"
          aria-pressed={options.wholeWord}
          title="Whole Word"
          onClick={() => void settings.set({ find: { wholeWord: !options.wholeWord } }).catch(() => {})}
          className={`${ICON} w-7 flex-col gap-0 text-[11px] font-medium leading-none ${options.wholeWord ? "bg-ink/10 text-ink" : ""}`}
        >
          ab
          <svg width="14" height="4" viewBox="0 0 14 4" aria-hidden>
            <path d="M1 0v3h12V0" fill="none" stroke="currentColor" strokeWidth="1.1" />
          </svg>
        </button>
        <span aria-live="polite" className="w-[4.5rem] text-right tabular-nums text-ink-faint">
          {label}
        </span>
        <button
          type="button"
          aria-label="Previous match"
          title={keyNames("Previous (⇧⌘G)")}
          disabled={!status.count}
          onClick={() => editor?.findNext(true)}
          className={ICON}
        >
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
            <path d="M2 6.5 5 3.5l3 3" fill="none" stroke="currentColor" strokeWidth="1.2" />
          </svg>
        </button>
        <button
          type="button"
          aria-label="Next match"
          title={keyNames("Next (⌘G)")}
          disabled={!status.count}
          onClick={() => editor?.findNext()}
          className={ICON}
        >
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
            <path d="M2 3.5 5 6.5l3-3" fill="none" stroke="currentColor" strokeWidth="1.2" />
          </svg>
        </button>
        <button type="button" aria-label="Close find" title="Close (Esc)" onClick={close} className={ICON}>
          <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden>
            <path d="M1 1l6 6M7 1L1 7" stroke="currentColor" strokeWidth="1.2" />
          </svg>
        </button>
      </div>
      {replacing && (
        <div className="flex items-center gap-1 pl-7">
          <input
            ref={replaceField}
            aria-label="Replace with"
            placeholder="Replace with"
            spellCheck={false}
            value={replacement}
            onChange={(e) => {
              undoesDocument.current = false;
              setReplacement(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                setReplaced(null);
                replace();
              }
            }}
            className={FIELD}
          />
          <button
            type="button"
            disabled={!status.count}
            onClick={replace}
            className={TEXT_BUTTON}
          >
            Replace
          </button>
          <button
            type="button"
            disabled={!status.count}
            onClick={() => {
              undoesDocument.current = true;
              setReplaced(editor?.replaceAll(replacement) ?? 0);
            }}
            className={TEXT_BUTTON}
          >
            All
          </button>
        </div>
      )}
    </div>
  );
}
