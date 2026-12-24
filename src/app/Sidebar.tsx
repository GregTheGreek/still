// The library sidebar (ARCHITECTURE.md sections 2 and 5): folders as a tree,
// documents newest first, search over names then contents, and
// move, Trash and new folders, all inside the library.

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  errorMessage,
  files,
  library,
  type DocumentEntry,
  type Dossier,
  type FolderEntry,
  type SearchEvent,
} from "../platform/commands";
import { onLibraryChanged } from "../platform/events";
import { FILE_MANAGER, keys, modKey } from "../platform/system";

type Hit = Extract<SearchEvent, { kind: "hit" }>;

export interface SidebarProps {
  /** The document this window shows. */
  current: string | null;
  /** The folder new documents go to. */
  folder: string;
  onSelectFolder(path: string): void;
  /** `newWindow` is true for ⌘-click, Ctrl-click on Linux. */
  onOpen(path: string, newWindow: boolean): void;
  /** Set to focus the search field; bumping it again refocuses. */
  focusSearch: number;
  /** A request from the menu bar for the current document. */
  request: { action: "move" | "new-folder"; nonce: number } | null;
  onError(message: string): void;
  /** True while the search field has focus or a move, new folder or menu is open. */
  onBusyChange?(busy: boolean): void;
  /** The latest research runs, while research is on. */
  research: {
    runs: Dossier[];
    /** Opens a run in the research panel. */
    onOpen(id: string): void;
    /** Shows all runs, or asks a new question. */
    onAction(action: "ai-past-research" | "ai-research"): void;
  } | null;
}

function allFolders(root: FolderEntry): FolderEntry[] {
  return [root, ...root.folders.flatMap(allFolders)];
}

function relative(root: string, path: string): string {
  return path.startsWith(root + "/") ? path.slice(root.length + 1) : path;
}

function displayName(d: { name: string }): string {
  return d.name.replace(/\.(md|markdown|txt)$/i, "");
}

export function Sidebar(props: SidebarProps) {
  const [tree, setTree] = useState<FolderEntry | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<Hit[]>([]);
  const [searching, setSearching] = useState(false);
  const [menu, setMenu] = useState<{ doc: DocumentEntry | null; folder: string; x: number; y: number } | null>(null);
  const [moving, setMoving] = useState<string | null>(null);
  const [newFolderIn, setNewFolderIn] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [searchFocused, setSearchFocused] = useState(false);
  const busy = searchFocused || !!menu || !!moving || !!newFolderIn;
  useEffect(() => props.onBusyChange?.(busy), [busy]);

  const refresh = () =>
    library
      .list()
      .then(setTree)
      .catch((e) => props.onError(errorMessage(e)));

  useEffect(() => {
    void refresh();
    const un = onLibraryChanged(() => void refresh());
    return () => void un.then((f) => f());
  }, []);

  useEffect(() => {
    if (props.focusSearch) searchRef.current?.focus();
  }, [props.focusSearch]);

  useEffect(() => {
    const r = props.request;
    if (!r || !props.current) {
      if (r?.action === "new-folder") setNewFolderIn(props.folder);
      return;
    }
    if (r.action === "move") setMoving(props.current);
    if (r.action === "new-folder") setNewFolderIn(props.folder);
  }, [props.request?.nonce]);

  // Search as the writer types, after a short pause; each search stops the last.
  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setHits([]);
      setSearching(false);
      return;
    }
    let live = true;
    const t = setTimeout(() => {
      setHits([]);
      setSearching(true);
      void library
        .search(q, (e) => {
          if (!live) return;
          if (e.kind === "hit") setHits((h) => [...h, e]);
          else setSearching(false);
        })
        .catch((e) => props.onError(errorMessage(e)));
    }, 120);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [query]);

  const folders = useMemo(() => (tree ? allFolders(tree) : []), [tree]);

  const act = async (f: () => Promise<unknown>) => {
    try {
      await f();
      await refresh();
    } catch (e) {
      props.onError(errorMessage(e));
    }
  };

  const toggle = (path: string) =>
    setCollapsed((c) => {
      const n = new Set(c);
      if (n.has(path)) n.delete(path);
      else n.add(path);
      return n;
    });

  const renderDoc = (d: DocumentEntry, depth: number): ReactNode => {
    const selected = d.path === props.current;
    return (
      <li key={d.path}>
        <button
          type="button"
          onClick={(e) => props.onOpen(d.path, modKey(e))}
          onContextMenu={(e) => {
            e.preventDefault();
            setMenu({ doc: d, folder: d.path.slice(0, d.path.lastIndexOf("/")), x: e.clientX, y: e.clientY });
          }}
          aria-current={selected ? "page" : undefined}
          style={{ paddingLeft: 12 + depth * 14 }}
          className={`block w-full truncate rounded-md py-1 pr-2 text-left ${
            selected ? "bg-ink/10 text-ink" : "text-ink/80 hover:bg-ink/5"
          }`}
        >
          <span className="block truncate">{d.title || displayName(d)}</span>
          {d.title && d.title !== displayName(d) && (
            <span className="block truncate text-[11px] text-ink-faint">{d.name}</span>
          )}
        </button>
      </li>
    );
  };

  const renderFolder = (f: FolderEntry, depth: number): ReactNode => {
    const open = !collapsed.has(f.path);
    const selected = f.path === props.folder;
    return (
      <li key={f.path}>
        <button
          type="button"
          onClick={() => {
            props.onSelectFolder(f.path);
            if (selected || !open) toggle(f.path);
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            setMenu({ doc: null, folder: f.path, x: e.clientX, y: e.clientY });
          }}
          aria-expanded={open}
          style={{ paddingLeft: 4 + depth * 14 }}
          className={`flex w-full items-center gap-1 rounded-md py-1 pr-2 text-left font-medium ${
            selected ? "text-ink" : "text-ink/70"
          } hover:bg-ink/5`}
        >
          <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden className={`transition-transform ${open ? "rotate-90" : ""}`}>
            <path d="M2 1l4 3-4 3z" fill="currentColor" />
          </svg>
          <span className="truncate">{f.name}</span>
        </button>
        {open && renderBody(f, depth + 1)}
      </li>
    );
  };

  const renderBody = (f: FolderEntry, depth: number): ReactNode => (
    <ul>
      {newFolderIn === f.path && (
        <NameInput
          depth={depth}
          initial=""
          label="Folder name"
          onDone={(name) => {
            setNewFolderIn(null);
            if (name) void act(() => library.createFolder(f.path, name));
          }}
        />
      )}
      {f.folders.map((c) => renderFolder(c, depth))}
      {f.documents.map((d) => renderDoc(d, depth))}
    </ul>
  );

  return (
    <nav
      aria-label="Library"
      className="flex h-full w-64 shrink-0 flex-col border-r border-ink/10 bg-paper font-sans text-[13px]"
    >
      <div className="h-11 shrink-0" data-tauri-drag-region />
      <div className="px-3 pb-2">
        <input
          ref={searchRef}
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === "Escape" && setQuery("")}
          onFocus={() => setSearchFocused(true)}
          onBlur={() => setSearchFocused(false)}
          placeholder="Search library"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          aria-label="Search library"
          className="w-full rounded-md bg-ink/5 px-2 py-1 text-ink outline-none placeholder:text-ink-faint focus:ring-1 focus:ring-ink/20"
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {query.trim() ? (
          <ul aria-label="Search results">
            {hits.map((h, i) => (
              <li key={`${h.path}:${h.lineNumber ?? 0}:${i}`}>
                <button
                  type="button"
                  onClick={(e) => props.onOpen(h.path, modKey(e))}
                  className="block w-full rounded-md px-2 py-1 text-left hover:bg-ink/5"
                >
                  <span className="block truncate text-ink">{h.title || displayName(h)}</span>
                  <span className="block truncate text-[11px] text-ink-faint">
                    {h.line ?? (tree ? relative(tree.path, h.path) : h.name)}
                  </span>
                </button>
              </li>
            ))}
            {!searching && hits.length === 0 && <li className="px-2 py-1 text-ink-faint">No matches</li>}
          </ul>
        ) : tree ? (
          renderBody(tree, 0)
        ) : null}
      </div>

      {props.research && (
        <section aria-label="Research" className="shrink-0 border-t border-ink/10 px-2 pt-2 pb-3">
          <div className="flex items-center justify-between px-2 pb-1">
            <h2 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-faint">Research</h2>
            {props.research.runs.length > 0 && (
              <button
                type="button"
                className="text-[12px] text-ink-faint hover:text-ink"
                onClick={() => props.research?.onAction("ai-past-research")}
              >
                All…
              </button>
            )}
          </div>
          <ul>
            {props.research.runs.map((d) => (
              <li key={d.id}>
                <button
                  type="button"
                  onClick={() => props.research?.onOpen(d.id)}
                  className="block w-full rounded-md px-2 py-1 text-left hover:bg-ink/5"
                >
                  <span className="block truncate text-ink">{d.question}</span>
                  <span className="block truncate text-[11px] text-ink-faint">
                    {d.phase === "planning" || d.phase === "researching"
                      ? "Researching…"
                      : `${new Date(d.created).toLocaleDateString()} · ${d.notes.length} ${d.notes.length === 1 ? "note" : "notes"}`}
                  </span>
                </button>
              </li>
            ))}
            {props.research.runs.length === 0 && (
              <li>
                <button
                  type="button"
                  onClick={() => props.research?.onAction("ai-research")}
                  className="block w-full rounded-md px-2 py-1 text-left text-ink-faint hover:bg-ink/5 hover:text-ink"
                >
                  {keys("Ask a question… ⌘⇧E")}
                </button>
              </li>
            )}
          </ul>
        </section>
      )}

      {menu && (
        <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)}>
          {menu.doc && (
            <>
              <MenuButton onClick={() => props.onOpen(menu.doc!.path, true)}>Open in New Window</MenuButton>
              <MenuButton onClick={() => setMoving(menu.doc!.path)}>Move To…</MenuButton>
              <MenuButton onClick={() => void act(() => library.revealInFinder(menu.doc!.path))}>
                Show in {FILE_MANAGER}
              </MenuButton>
              <MenuButton onClick={() => void act(() => files.trash(menu.doc!.path))}>Move to Trash</MenuButton>
            </>
          )}
          {!menu.doc && (
            <>
              <MenuButton onClick={() => setNewFolderIn(menu.folder)}>New Folder…</MenuButton>
              <MenuButton onClick={() => void act(() => library.revealInFinder(menu.folder))}>
                Show in {FILE_MANAGER}
              </MenuButton>
              {tree && menu.folder !== tree.path && (
                <MenuButton onClick={() => void act(() => files.trash(menu.folder))}>Move to Trash</MenuButton>
              )}
            </>
          )}
        </ContextMenu>
      )}

      {moving && tree && (
        <div className="border-t border-ink/10 px-3 py-2" role="dialog" aria-label="Move to folder">
          <p className="pb-1 text-ink-faint">Move to</p>
          <ul className="max-h-48 overflow-y-auto">
            {folders.map((f) => (
              <li key={f.path}>
                <button
                  type="button"
                  className="block w-full truncate rounded-md px-2 py-1 text-left hover:bg-ink/5"
                  onClick={() => {
                    const p = moving;
                    setMoving(null);
                    void act(() => files.move(p, f.path));
                  }}
                >
                  {f.path === tree.path ? "Library" : relative(tree.path, f.path)}
                </button>
              </li>
            ))}
          </ul>
          <button type="button" className="mt-1 text-ink-faint hover:text-ink" onClick={() => setMoving(null)}>
            Cancel
          </button>
        </div>
      )}
    </nav>
  );
}

function NameInput(props: { depth: number; initial: string; label: string; onDone(name: string | null): void }) {
  const [value, setValue] = useState(props.initial);
  const done = useRef(false);
  const finish = (v: string | null) => {
    if (done.current) return;
    done.current = true;
    props.onDone(v?.trim() || null);
  };
  return (
    <li style={{ paddingLeft: 8 + props.depth * 14 }} className="py-0.5 pr-2">
      <input
        autoFocus
        aria-label={props.label}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onFocus={(e) => e.target.select()}
        onKeyDown={(e) => {
          if (e.key === "Enter") finish(value);
          if (e.key === "Escape") finish(null);
        }}
        onBlur={() => finish(value)}
        className="w-full rounded-md bg-ink/5 px-1 py-0.5 text-ink outline-none ring-1 ring-ink/20"
      />
    </li>
  );
}

function ContextMenu(props: { x: number; y: number; onClose(): void; children: ReactNode }) {
  useEffect(() => {
    const close = () => props.onClose();
    const esc = (e: KeyboardEvent) => e.key === "Escape" && props.onClose();
    window.addEventListener("click", close);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", esc);
    };
  }, [props]);
  return (
    <div
      role="menu"
      style={{ left: props.x, top: props.y }}
      className="fixed z-50 min-w-44 rounded-lg border border-ink/10 bg-paper p-1 text-[13px] shadow-lg"
    >
      {props.children}
    </div>
  );
}

function MenuButton(props: { onClick(): void; children: ReactNode }) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={props.onClick}
      className="block w-full rounded-md px-3 py-1 text-left text-ink hover:bg-ink/10"
    >
      {props.children}
    </button>
  );
}
