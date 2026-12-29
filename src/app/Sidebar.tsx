// The library sidebar (ARCHITECTURE.md sections 2 and 5): folders as a tree,
// documents newest first, search over names then contents, and new,
// renamed and trashed folders (asking first when one holds pages), and
// pages and folders moved by dragging them onto a folder, or pages by
// Move To…, all inside the library.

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
  /** Opens a new untitled tab that will be saved in `folder`. */
  onNewPage(folder: string): void;
  /** `newWindow` is true for ⌘-click, Ctrl-click on Linux. */
  onOpen(path: string, newWindow: boolean): void;
  /** Set to focus the search field; bumping it again refocuses. */
  focusSearch: number;
  /** A request from the menu bar for the current document. */
  request: { action: "move" | "new-folder"; nonce: number } | null;
  onError(message: string): void;
  /** True while the search field has focus, a menu is open, or a move, drag or folder name is under way. */
  onBusyChange?(busy: boolean): void;
  /** Opens the Practice panel (section 20). */
  onPractice?(): void;
  onCustomize?(): void;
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

function parentOf(path: string): string {
  return path.slice(0, path.lastIndexOf("/"));
}

/** Every page in a folder and the folders inside it. */
function pageCount(f: FolderEntry): number {
  return f.documents.length + f.folders.reduce((n, c) => n + pageCount(c), 0);
}

/** Pixels the pointer moves before pressing on a page or folder becomes a drag. */
const DRAG_SLOP = 5;
/** The sidebar's buttons that aren't rows of the tree, such as Research's Show All: a faint fill shows they can be clicked. */
const QUIET_BUTTON = "rounded-md bg-ink/[0.06] text-ink/70 hover:bg-ink/10 hover:text-ink";

interface Drag {
  path: string;
  title: string;
  folder: boolean;
  x: number;
  y: number;
  /** The folder under the pointer, when the page or folder can go there. */
  target: string | null;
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
  const [renaming, setRenaming] = useState<string | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const pressed = useRef<{ path: string; title: string; folder: boolean; x: number; y: number } | null>(null);
  const [confirmTrash, setConfirmTrash] = useState<{ path: string; name: string; pages: number } | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const skipClick = useRef(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const [searchFocused, setSearchFocused] = useState(false);
  const busy = searchFocused || !!menu || !!moving || !!newFolderIn || !!renaming || !!drag || !!confirmTrash;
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

  // Dragging a page or folder: pressing on it and moving a few pixels starts
  // the drag; letting go over a folder, or over a page inside one, moves it
  // there. A folder can't go into itself or a folder inside it.
  useEffect(() => {
    const move = (e: PointerEvent) => {
      const p = pressed.current;
      if (!p) return;
      if (!dragRef.current && Math.hypot(e.clientX - p.x, e.clientY - p.y) < DRAG_SLOP) return;
      const over = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-folder]");
      const folder = over?.dataset.folder ?? null;
      const allowed =
        !!folder &&
        folder !== parentOf(p.path) &&
        !(p.folder && (folder === p.path || folder.startsWith(`${p.path}/`)));
      dragRef.current = {
        path: p.path,
        title: p.title,
        folder: p.folder,
        x: e.clientX,
        y: e.clientY,
        target: allowed ? folder : null,
      };
      setDrag(dragRef.current);
    };
    const up = () => {
      const d = dragRef.current;
      pressed.current = null;
      dragRef.current = null;
      if (!d) return;
      skipClick.current = true;
      setDrag(null);
      if (!d.target) return;
      const into = d.target;
      if (!d.folder) return void act(() => files.move(d.path, into));
      void act(async () => follow(d.path, await library.moveFolder(d.path, into)));
    };
    const cancel = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !dragRef.current) return;
      pressed.current = null;
      dragRef.current = null;
      skipClick.current = true;
      setDrag(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("keydown", cancel);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("keydown", cancel);
    };
  }, []);

  const renameFolder = (f: FolderEntry, name: string | null) => {
    setRenaming(null);
    if (!name || name === f.name) return;
    void act(async () => follow(f.path, await library.renameFolder(f.path, name)));
  };

  /** Keeps a moved or renamed folder, and the folders inside it, collapsed or open as they were. */
  function follow(from: string, to: string) {
    setCollapsed((c) => new Set([...c].map((p) => (p === from || p.startsWith(`${from}/`) ? to + p.slice(from.length) : p))));
  }

  /** Asks first when the folder holds pages; an empty one goes straight to the Trash. */
  const trashFolder = (path: string) => {
    const f = folders.find((x) => x.path === path);
    const pages = f ? pageCount(f) : 0;
    if (pages === 0) return void act(() => files.trash(path));
    setConfirmTrash({ path, name: f!.name, pages });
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
          onPointerDown={(e) => {
            skipClick.current = false;
            if (e.button === 0) pressed.current = { path: d.path, title: d.title || displayName(d), folder: false, x: e.clientX, y: e.clientY };
          }}
          onClick={(e) => {
            if (skipClick.current) return void (skipClick.current = false);
            props.onOpen(d.path, modKey(e));
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            setMenu({ doc: d, folder: parentOf(d.path), x: e.clientX, y: e.clientY });
          }}
          aria-current={selected ? "page" : undefined}
          style={{ paddingLeft: 12 + depth * 14 }}
          className={`block w-full truncate rounded-md py-1 pr-2 text-left ${
            drag?.path === d.path ? "opacity-40" : ""
          } ${selected ? "bg-ink/10 text-ink" : "text-ink/80 hover:bg-ink/5"}`}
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
    const target = drag?.target === f.path;
    return (
      <li key={f.path} data-folder={f.path}>
        {renaming === f.path ? (
          <ul>
            <NameInput depth={depth} initial={f.name} label="Folder name" onDone={(name) => renameFolder(f, name)} />
          </ul>
        ) : (
        <button
          type="button"
          onPointerDown={(e) => {
            skipClick.current = false;
            if (e.button === 0) pressed.current = { path: f.path, title: f.name, folder: true, x: e.clientX, y: e.clientY };
          }}
          onClick={() => {
            if (skipClick.current) return void (skipClick.current = false);
            props.onSelectFolder(f.path);
            if (selected || !open) toggle(f.path);
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            setMenu({ doc: null, folder: f.path, x: e.clientX, y: e.clientY });
          }}
          aria-expanded={open}
          aria-current={selected ? "true" : undefined}
          style={{ paddingLeft: 4 + depth * 14 }}
          className={`flex w-full items-center gap-1 rounded-md py-1 pr-2 text-left font-medium ${
            drag?.path === f.path ? "opacity-40" : ""
          } ${selected ? "text-ink" : "text-ink/70"} ${target ? "bg-ink/10 ring-1 ring-ink/25" : "hover:bg-ink/5"}`}
        >
          <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden className={`transition-transform ${open ? "rotate-90" : ""}`}>
            <path d="M2 1l4 3-4 3z" fill="currentColor" />
          </svg>
          <FolderIcon />
          <span className="truncate">{f.name}</span>
          {!open && f.documents.length > 0 && (
            <span className="ml-auto pl-2 text-[11px] font-normal text-ink-faint">{f.documents.length}</span>
          )}
        </button>
        )}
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
      {depth > 0 && f.folders.length === 0 && f.documents.length === 0 && newFolderIn !== f.path && (
        <li style={{ paddingLeft: 12 + depth * 14 }} className="py-1 text-ink-faint">
          No pages
        </li>
      )}
    </ul>
  );

  return (
    <nav
      aria-label="Library"
      className="flex h-full w-full shrink-0 select-none flex-col bg-paper font-sans text-[13px]"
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
          className="w-full select-text rounded-md bg-ink/5 px-2 py-1 text-ink outline-none placeholder:text-ink-faint focus:ring-1 focus:ring-ink/20"
        />
      </div>
      {!query.trim() && tree && (
        <div
          data-folder={tree.path}
          className={`mx-2 flex items-center justify-between rounded-md pr-1 ${
            drag?.target === tree.path ? "bg-ink/10 ring-1 ring-ink/25" : ""
          }`}
        >
          <button
            type="button"
            onClick={() => props.onSelectFolder(tree.path)}
            onContextMenu={(e) => {
              e.preventDefault();
              setMenu({ doc: null, folder: tree.path, x: e.clientX, y: e.clientY });
            }}
            aria-current={props.folder === tree.path ? "true" : undefined}
            className={`flex-1 px-2 py-1 text-left text-[11px] font-semibold uppercase tracking-[0.06em] ${
              props.folder === tree.path ? "text-ink" : "text-ink-faint hover:text-ink"
            }`}
          >
            Library
          </button>
          <button
            type="button"
            aria-label="New Folder"
            title="New Folder"
            onClick={() => setNewFolderIn(tree.path)}
            className="rounded p-1 text-ink-faint hover:bg-ink/5 hover:text-ink"
          >
            <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.3">
              <path d="M1.5 4.5v8a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1v-6.5a1 1 0 0 0-1-1H8L6.5 3h-4a1 1 0 0 0-1 1.5z" />
              <path d="M8 7.5v4M6 9.5h4" />
            </svg>
          </button>
        </div>
      )}
      <div
        className="min-h-0 flex-1 overflow-y-auto px-2 pb-4"
        onContextMenu={(e) => {
          if (e.defaultPrevented || !tree || query.trim()) return;
          e.preventDefault();
          setMenu({ doc: null, folder: tree.path, x: e.clientX, y: e.clientY });
        }}
      >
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

      {props.onPractice && (
        <div className="shrink-0 border-t border-ink/10 px-2 pt-2 pb-2">
          <button
            type="button"
            onClick={props.onPractice}
            className={`flex w-full items-baseline justify-between px-2 py-1.5 text-left ${QUIET_BUTTON}`}
          >
            <span className="text-[11px] font-semibold uppercase tracking-[0.06em]">Practice</span>
            <span className="text-[12px]">One exercise a day</span>
          </button>
        </div>
      )}

      {props.research && (
        <section aria-label="Research" className="shrink-0 border-t border-ink/10 px-2 pt-2 pb-3">
          <div className="flex items-center justify-between px-2 pb-1">
            <h2 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-faint">Research</h2>
            {props.research.runs.length > 0 && (
              <button
                type="button"
                className={`px-2 py-0.5 text-[12px] ${QUIET_BUTTON}`}
                onClick={() => props.research?.onAction("ai-past-research")}
              >
                Show All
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
                  className={`block w-full px-2 py-1 text-left ${QUIET_BUTTON}`}
                >
                  {keys("Ask a question… ⌘⇧E")}
                </button>
              </li>
            )}
          </ul>
        </section>
      )}

      {props.onCustomize && (
        <button type="button" onClick={props.onCustomize} className="shrink-0 border-t border-ink/10 px-4 py-2.5 text-left text-[12px] text-ink/70 hover:bg-ink/5 hover:text-ink">
          Customize Still…
        </button>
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
              <MenuButton onClick={() => props.onNewPage(menu.folder)}>New Page</MenuButton>
              <MenuButton onClick={() => setNewFolderIn(menu.folder)}>New Folder…</MenuButton>
              {tree && menu.folder !== tree.path && (
                <MenuButton onClick={() => setRenaming(menu.folder)}>Rename…</MenuButton>
              )}
              <MenuButton onClick={() => void act(() => library.revealInFinder(menu.folder))}>
                Show in {FILE_MANAGER}
              </MenuButton>
              {tree && menu.folder !== tree.path && (
                <MenuButton onClick={() => trashFolder(menu.folder)}>Move to Trash…</MenuButton>
              )}
            </>
          )}
        </ContextMenu>
      )}

      {drag && (
        <div
          aria-hidden
          style={{ left: drag.x + 12, top: drag.y + 8 }}
          className="pointer-events-none fixed z-50 max-w-56 truncate rounded-md border border-ink/10 bg-paper px-2 py-1 text-ink shadow-lg"
        >
          {drag.title}
          {drag.target && tree && (
            <span className="block truncate text-[11px] text-ink-faint">
              Move to {drag.target === tree.path ? "Library" : relative(tree.path, drag.target)}
            </span>
          )}
        </div>
      )}

      {confirmTrash && (
        <div
          className="border-t border-ink/10 px-3 py-2"
          role="alertdialog"
          aria-label="Move folder to Trash"
          onKeyDown={(e) => e.key === "Escape" && setConfirmTrash(null)}
        >
          <p className="pb-2 text-ink">
            Move “{confirmTrash.name}” and its {confirmTrash.pages} {confirmTrash.pages === 1 ? "page" : "pages"} to the Trash?
          </p>
          <p className="pb-2 text-[12px] text-ink-faint">You can put them back from the Trash.</p>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              className="rounded-md px-2 py-1 text-ink-faint hover:bg-ink/5 hover:text-ink"
              onClick={() => setConfirmTrash(null)}
            >
              Cancel
            </button>
            <button
              type="button"
              autoFocus
              className="rounded-md bg-ink/10 px-2 py-1 text-ink hover:bg-ink/15"
              onClick={() => {
                const p = confirmTrash.path;
                setConfirmTrash(null);
                void act(() => files.trash(p));
              }}
            >
              Move to Trash
            </button>
          </div>
        </div>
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

function FolderIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.3" className="shrink-0 opacity-60">
      <path d="M1.5 4.5v8a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1v-6.5a1 1 0 0 0-1-1H8L6.5 3h-4a1 1 0 0 0-1 1.5z" />
    </svg>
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
        className="w-full select-text rounded-md bg-ink/5 px-1 py-0.5 text-ink outline-none ring-1 ring-ink/20"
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
