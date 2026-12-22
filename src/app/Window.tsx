// A document window (ARCHITECTURE.md sections 2, 5 and 6): the writing
// column, the library sidebar, the status line, and the bars for changes
// made on disk. Saving rules live in document.ts.

import { useCallback, useEffect, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  adoptFeedback,
  errorMessage,
  files,
  library,
  links,
  settings as settingsApi,
  style,
  windows,
  type Settings,
  type WindowInit,
} from "../platform/commands";
import {
  onAppWillQuit,
  onDocumentChangedOnDisk,
  onDocumentMoved,
  onMenuAction,
  onSettingsChanged,
} from "../platform/events";
import { DocumentSession, type DocState } from "./document";
import { Sidebar, type SidebarProps } from "./Sidebar";
import { StatusLine, count } from "./StatusLine";
import { createEditor, IMAGE_FILE, type Editor } from "../editor/editor-handle";
import { useReview } from "./useReview";

type DocInit = Extract<WindowInit, { kind: "document" }>;

const WIDTHS = { narrow: "56ch", medium: "64ch", wide: "76ch" } as const;
const FONTS = { mono: "font-mono", sans: "font-sans", serif: "font-serif" } as const;
const TYPING_IDLE_MS = 1500;
/** The document key before a first save: "untitled:<window label>". */
const UNTITLED_KEY = `untitled:${getCurrentWindow().label}`;

export function DocumentWindow({ init, initialSettings }: { init: DocInit; initialSettings: Settings }) {
  const [settings, setSettings] = useState(initialSettings);
  const [doc, setDoc] = useState<DocState>({ path: init.path, autoName: init.autoName, notice: null });
  const [folder, setFolder] = useState(init.folder);
  const [sidebar, setSidebar] = useState(false);
  const [focusSearch, setFocusSearch] = useState(0);
  const [request, setRequest] = useState<SidebarProps["request"]>(null);
  const [typing, setTyping] = useState(false);
  const [counts, setCounts] = useState({ counts: count(""), selection: false });
  const [error, setError] = useState<string | null>(null);
  const [modesVersion, setModesVersion] = useState(0);
  const session = useRef<DocumentSession | null>(null);
  const surface = useRef<Editor | null>(null);
  const writing = useRef(initialSettings.writing);
  writing.current = settings.writing;
  const [editor, setEditor] = useState<Editor | null>(null);
  const mount = useRef<HTMLDivElement>(null);
  const typingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const report = useCallback(() => {
    const s = session.current;
    if (!s) return;
    void windows
      .setDocument({ path: s.path, caret: surface.current?.caret() ?? 0, autoName: s.autoName, folder: s.folder })
      .catch(() => {});
  }, []);

  const updateCounts = useCallback(() => {
    const stats = surface.current?.stats();
    if (stats) setCounts({ counts: { words: stats.words, characters: stats.characters }, selection: stats.selection });
  }, []);

  // Create the session and the editing surface once.
  useEffect(() => {
    // Until its first save, an untitled document's feedback is kept under
    // this window's key; the save hands it to the new path (section 9).
    let untitled = init.path === null;
    const s = new DocumentSession(files, { path: init.path, autoName: init.autoName, folder: init.folder }, (st) => {
      if (untitled && st.path) {
        untitled = false;
        void adoptFeedback(UNTITLED_KEY, st.path).catch((e) => setError(errorMessage(e)));
      }
      setDoc(st);
      report();
    });
    session.current = s;
    const surf = createEditor(mount.current!, {
      smartPunctuation: () => writing.current.smartPunctuation,
      openLink: (href) => void links.open(href).catch((e) => setError(errorMessage(e))),
      checkStyle: (text) => style.check(text),
      resolveImage(src) {
        const docPath = session.current?.path;
        const base = docPath ? docPath.slice(0, docPath.lastIndexOf("/")) : session.current?.folder;
        return base && !src.startsWith("/") ? convertFileSrc(`${base}/${src}`) : convertFileSrc(src);
      },
      onChange(text) {
        session.current?.edit(text);
        setTyping(true);
        if (typingTimer.current) clearTimeout(typingTimer.current);
        typingTimer.current = setTimeout(() => setTyping(false), TYPING_IDLE_MS);
        updateCounts();
      },
      onSelection: updateCounts,
    });
    surface.current = surf;
    setEditor(surf);
    let disposed = false;
    s.load()
      .catch((e) => {
        // The file is gone; keep whatever text was left from the last quit.
        if (!init.unsaved) throw e;
        s.moved(null, false);
        return "";
      })
      .then((text) => {
        // StrictMode and fast window changes can destroy this editor before the file arrives.
        if (disposed) return;
        if (init.unsaved) s.restoreUnsaved(init.unsaved);
        surf.setText(init.unsaved ?? text, init.caret);
        updateCounts();
      })
      .catch((e) => !disposed && setError(errorMessage(e)))
      .finally(() => !disposed && surf.focus());
    return () => {
      disposed = true;
      void s.save();
      s.dispose();
      setEditor(null);
      surf.destroy();
    };
  }, [init, report, updateCounts]);

  useEffect(() => {
    // StrictMode replays this effect after the editor's own cleanup destroyed it.
    if (!editor || editor.view.isDestroyed) return;
    editor.setModes({ focusUnit: settings.writing.focusUnit, typewriterHeight: settings.writing.typewriterHeight });
  }, [editor, settings.writing.focusUnit, settings.writing.typewriterHeight]);

  useReview(editor, settings, {
    key: () => session.current?.path ?? UNTITLED_KEY,
    title: () => editor?.blocks()[0]?.markdown.replace(/^#+\s*/, "").slice(0, 80) ?? "",
    folder: () => settings.library.folder,
  });

  const save = useCallback(async () => {
    await session.current?.save();
    report();
  }, [report]);

  /** Shows `path` in this window, or in its own window. */
  const openDocument = useCallback(
    async (path: string, newWindow: boolean) => {
      const s = session.current;
      if (!s || path === s.path) return;
      if (newWindow) return void windows.open(path).catch((e) => setError(errorMessage(e)));
      if (await windows.focusDocument(path)) return;
      await s.save();
      const next = new DocumentSession(files, { path, autoName: false, folder: s.folder }, (st) => {
        setDoc(st);
        report();
      });
      try {
        const text = await next.load();
        s.dispose();
        session.current = next;
        surface.current?.setText(text, 0);
        surface.current?.focus();
        updateCounts();
        report();
      } catch (e) {
        setError(errorMessage(e));
      }
    },
    [report, updateCounts],
  );

  const insertImages = useCallback(async (paths: string[]) => {
    const s = session.current;
    if (!s) return;
    if (!s.path) await s.save();
    if (!s.path) return setError("Type something first, so the document has a folder for its images.");
    for (const p of paths) {
      try {
        const rel = await files.copyImage(s.path, p);
        surface.current?.insertImage(rel, p.slice(p.lastIndexOf("/") + 1).replace(/\.[^.]+$/, ""));
      } catch (e) {
        setError(errorMessage(e));
      }
    }
  }, []);

  const importFiles = useCallback(
    async (paths: string[]) => {
      if (!paths.length) return;
      try {
        const copies = await library.import(paths, session.current?.folder ?? folder);
        for (const [i, p] of copies.entries()) await openDocument(p, i > 0 || !!session.current?.path);
      } catch (e) {
        setError(errorMessage(e));
      }
    },
    [folder, openDocument],
  );

  // Events from Rust.
  useEffect(() => {
    const subs = [
      onSettingsChanged(setSettings),
      onDocumentChangedOnDisk(async (path) => {
        const s = session.current;
        if (!s || s.path !== path) return;
        const text = await s.changedOnDisk();
        if (text !== null) {
          const caret = surface.current?.caret() ?? 0;
          surface.current?.setText(text, Math.min(caret, text.length));
          updateCounts();
        }
      }),
      onDocumentMoved((from, to, renamed) => {
        const s = session.current;
        if (s && s.path === from) s.moved(to, renamed);
      }),
      onAppWillQuit(async () => {
        await session.current?.save();
        await windows.readyToQuit(surface.current?.caret() ?? null, session.current?.unsavedText() ?? null);
      }),
      // Closing a window saves it; one whose text can't be saved stays open.
      getCurrentWindow().onCloseRequested(async (e) => {
        await session.current?.save();
        if (session.current?.unsavedText() != null) {
          e.preventDefault();
          setError("Choose which version to keep before closing this window.");
        }
      }),
      onMenuAction((action) => {
        switch (action) {
          case "save":
            return void save();
          case "toggle-library":
            return setSidebar((v) => !v);
          case "search-library":
            setSidebar(true);
            return setFocusSearch((n) => n + 1);
          case "import":
            return void library.chooseImportFiles().then(importFiles);
          case "rename":
          case "move":
          case "new-folder":
            setSidebar(true);
            return setRequest({ action, nonce: Date.now() });
          case "trash": {
            const p = session.current?.path;
            if (p) void files.trash(p).catch((e) => setError(errorMessage(e)));
            return;
          }
          case "focus-mode":
          case "typewriter-mode":
          case "style-check": {
            const ed = surface.current;
            const key = action === "focus-mode" ? "focus" : action === "typewriter-mode" ? "typewriter" : "styleCheck";
            if (ed) ed.setModes({ [key]: !ed.modes()[key] });
            return setModesVersion((n) => n + 1);
          }
          case "text-bigger":
          case "text-smaller": {
            const size = settings.writing.size + (action === "text-bigger" ? 1 : -1);
            if (size >= 12 && size <= 32) void settingsApi.set({ writing: { size } });
            return;
          }
          default:
            if (action.startsWith("format:")) surface.current?.format(action.slice("format:".length));
        }
      }),
      getCurrentWebview().onDragDropEvent((e) => {
        if (e.payload.type !== "drop") return;
        // Images go into the document, copied next to it; Markdown files are imported.
        const images = e.payload.paths.filter((p) => IMAGE_FILE.test(p));
        void importFiles(e.payload.paths.filter((p) => !IMAGE_FILE.test(p)));
        if (images.length) void insertImages(images);
      }),
    ];
    const blur = () => void save();
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("blur", blur);
      subs.forEach((p) => void p.then((un) => un()));
    };
  }, [save, importFiles, insertImages, settings.writing.size, updateCounts]);

  // Remember the caret now and then, for restoring the window.
  useEffect(() => {
    const t = setInterval(report, 10_000);
    return () => clearInterval(t);
  }, [report]);

  // Chrome fades while typing and comes back when the pointer moves.
  useEffect(() => {
    document.documentElement.toggleAttribute("data-typing", typing);
    if (!typing) return;
    // Scrolling under a still pointer also fires mousemove; only real movement counts.
    let from: [number, number] | null = null;
    const wake = (e: MouseEvent) => {
      from ??= [e.screenX, e.screenY];
      if (Math.abs(e.screenX - from[0]) + Math.abs(e.screenY - from[1]) > 4) setTyping(false);
    };
    window.addEventListener("mousemove", wake);
    return () => window.removeEventListener("mousemove", wake);
  }, [typing]);

  // The View menu's checkmarks follow this window's modes while it is focused.
  useEffect(() => {
    const sync = () => {
      const m = surface.current?.modes();
      void windows
        .setMenuChecks({
          "toggle-library": sidebar,
          "focus-mode": !!m?.focus,
          "typewriter-mode": !!m?.typewriter,
          "style-check": !!m?.styleCheck,
        })
        .catch(() => {});
    };
    if (document.hasFocus()) sync();
    window.addEventListener("focus", sync);
    return () => window.removeEventListener("focus", sync);
  }, [sidebar, modesVersion, editor, settings]);

  // Theme, applied to the whole window.
  useEffect(() => {
    const t = settings.writing.theme;
    if (t === "system") delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = t;
  }, [settings.writing.theme]);

  const selectFolder = (path: string) => {
    setFolder(path);
    if (session.current) session.current.folder = path;
    report();
  };


  const notice = doc.notice;
  const w = settings.writing;

  return (
    <div className="flex h-screen bg-paper text-ink">
      {sidebar && (
        <Sidebar
          current={doc.path}
          folder={folder}
          onSelectFolder={selectFolder}
          onOpen={(p, n) => void openDocument(p, n)}
          focusSearch={focusSearch}
          request={request}
          onError={setError}
        />
      )}
      <main className="relative flex min-w-0 flex-1 flex-col">
        <div data-tauri-drag-region className="h-11 shrink-0" />
        {notice?.kind === "conflict" && (
          <Bar text="This document was changed by another app.">
            <BarButton onClick={() => void session.current?.keepMine()}>Keep mine</BarButton>
            <BarButton
              onClick={() =>
                void session.current?.useDisk().then((t) => {
                  surface.current?.setText(t, 0);
                  updateCounts();
                })
              }
            >
              Use the file on disk
            </BarButton>
          </Bar>
        )}
        {notice?.kind === "deleted" && (
          <Bar text="This document was deleted or moved away. Your text is still here.">
            <BarButton onClick={() => void session.current?.saveAgain()}>Save it again</BarButton>
          </Bar>
        )}
        {notice?.kind === "read-only" && (
          <Bar text="This file isn't UTF-8 text, so Writer opened it read-only." />
        )}
        {(notice?.kind === "error" || error) && (
          <Bar text={notice?.kind === "error" ? `Couldn't save: ${notice.message}` : error!}>
            {error && <BarButton onClick={() => setError(null)}>Dismiss</BarButton>}
          </Bar>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div
            ref={mount}
            style={{ maxWidth: WIDTHS[w.width], fontSize: w.size }}
            className={`mx-auto min-h-full px-6 pb-32 pt-12 leading-[1.6] ${FONTS[w.font]}`}
          />
        </div>
        <StatusLine counts={counts.counts} selection={counts.selection} hidden={typing} note={null} />
      </main>
    </div>
  );
}

function Bar(props: { text: string; children?: React.ReactNode }) {
  return (
    <div
      role="status"
      className="mx-auto mb-2 flex w-fit max-w-[min(92%,48rem)] items-center gap-3 rounded-lg bg-ink/5 px-3 py-1.5 font-sans text-[12px] text-ink/80"
    >
      <span className="flex-1">{props.text}</span>
      {props.children}
    </div>
  );
}

function BarButton(props: { onClick(): void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={props.onClick} className="rounded-md px-2 py-0.5 font-medium text-ink hover:bg-ink/10">
      {props.children}
    </button>
  );
}
