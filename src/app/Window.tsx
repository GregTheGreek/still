// A document window (ARCHITECTURE.md sections 2, 5 and 6): tabs of
// documents, the tab bar and the library sidebar that reveal near the
// window's edges, and everything that acts on the window as a whole: menu
// commands, opening documents, dropped files and quitting. Each tab's
// document and editor live in DocumentTab.tsx.

import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  aiSettings,
  errorMessage,
  files,
  library,
  settings as settingsApi,
  windows,
  type Dossier,
  type Settings,
  type SyntaxPart,
  type TabDoc,
  type WindowInit,
} from "../platform/commands";
import { onAppWillQuit, onDocumentMoved, onMenuAction, onOpenRequests, onSettingsChanged } from "../platform/events";
import { IMAGE_FILE, SYNTAX_PARTS } from "../editor/editor-handle";
import { DocumentTab, type TabHandle } from "./DocumentTab";
import type { DocState } from "./document";
import { Sidebar, type SidebarProps } from "./Sidebar";
import { TabBar } from "./TabBar";
import { useEdgeReveal } from "./useEdgeReveal";
import { mergeSettings, useWorkspace } from "../workspace/useWorkspace";
import { order, typography, windowLayout, workspaceStyle } from "../workspace/layout";
import "../workspace/layout.css";
import { exerciseAt, onPracticeChanged, practice as practiceApi, type Practice } from "../practice/api";

// Practice loads only when the writer opens it (section 20).
const PracticePanel = lazy(() => import("../practice/PracticePanel").then((m) => ({ default: m.PracticePanel })));

const Customize = lazy(() => import("../workspace/Customize").then((m) => ({ default: m.Customize })));

type DocInit = Extract<WindowInit, { kind: "document" }>;

interface Tab {
  id: number;
  /** What the tab opened with; a new value would make it a different document. */
  init: TabDoc;
  path: string | null;
  autoName: boolean;
}

const LABEL = getCurrentWindow().label;
const TYPING_IDLE_MS = 1500;
/** The tab bar reveals when the pointer is this close to the top. */
const TOP_ZONE = 40;
/** The sidebar reveals when the pointer rests this close to the left edge… */
const LEFT_ZONE = 12;
/** …for this long, so crossing the edge on the way elsewhere doesn't open it. */
const LEFT_DWELL_MS = 150;
/** How many research runs the library lists. */
const RECENT_RUNS = 3;
const UNTITLED: TabDoc = { path: null, caret: 0, autoName: true };

function titleOf(path: string | null): string {
  if (!path) return "Untitled";
  return path.slice(path.lastIndexOf("/") + 1).replace(/\.(md|markdown|txt)$/i, "");
}

export function DocumentWindow({ init, initialSettings }: { init: DocInit; initialSettings: Settings }) {
  const nextId = useRef(1);
  const makeTab = (doc: TabDoc): Tab => ({ id: nextId.current++, init: doc, path: doc.path, autoName: doc.autoName });
  const [state, setState] = useState(() => {
    const tabs = (init.tabs.length ? init.tabs : [UNTITLED]).map(makeTab);
    return { tabs, activeId: tabs[Math.min(init.active, tabs.length - 1)].id };
  });
  const cur = useRef(state);
  cur.current = state;
  const { tabs, activeId } = state;
  const handles = useRef(new Map<number, TabHandle>());
  const active = () => handles.current.get(cur.current.activeId);

  const [settings, setSettings] = useState(initialSettings);
  const receive = useCallback((next: Settings) => setSettings((prev) => mergeSettings(prev, next)), []);
  const [folder, setFolder] = useState(init.folder);
  const workspace = useWorkspace(settings, receive, () => active()?.focus(), (error) => active()?.showError(error));
  const { profile, editing } = workspace;
  const { library: rail, practice: practiceLayout } = profile.panels;
  const [viewport, setViewport] = useState(window.innerWidth);
  useEffect(() => {
    const resize = () => setViewport(window.innerWidth);
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  // Menu toggles are temporary per window. Previewing doesn't overwrite them.
  const [pinOverride, setPinned] = useState<boolean | null>(null);
  const [outlineOverride, setOutline] = useState<boolean | null>(null);
  const [practiceOverride, setPracticeOverride] = useState<number | null>(null);
  const [zoom, setZoom] = useState(0);
  const pinned = (!editing ? pinOverride : null) ?? rail.mode === "pinned";
  const outline = (!editing ? outlineOverride : null) ?? profile.panels.outline.mode !== "hidden";
  const defaultPracticeWidth = useRef(init.practiceWidth ?? null);
  const practiceWidth = editing ? practiceLayout.width : practiceOverride ??
    (workspace.book.active === null ? defaultPracticeWidth.current : null) ?? practiceLayout.width;
  const { theme, size } = typography(profile, settings.writing);
  const viewState = useRef({ pinned, outline, size, profile, editing });
  viewState.current = { pinned, outline, size, profile, editing };
  const appliedRevision = useRef(workspace.book.revision);
  const resetOverrides = useCallback(() => {
    setPinned(null);
    setOutline(null);
    setPracticeOverride(null);
    setZoom(0);
  }, []);
  useEffect(() => {
    if (!editing && appliedRevision.current !== workspace.book.revision) {
      appliedRevision.current = workspace.book.revision;
      resetOverrides();
    }
  }, [workspace.book.revision, editing, resetOverrides]);
  const folderRef = useRef(folder);
  folderRef.current = folder;
  const [sidebarBusy, setSidebarBusy] = useState(false);
  const [focusSearch, setFocusSearch] = useState(0);
  const [request, setRequest] = useState<SidebarProps["request"]>(null);
  const [typing, setTyping] = useState(false);
  const [modesVersion, setModesVersion] = useState(0);
  const typingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [practiceOpen, setPracticeOpen] = useState(false);
  const practiceOpenRef = useRef(practiceOpen);
  practiceOpenRef.current = practiceOpen;
  /** The active practice, once Practice opened or a tab shows a page in the Practice folder. */
  const [practiceState, setPracticeState] = useState<Practice | null | undefined>(undefined);
  /** Exercise cards the writer folded away or unfolded here, by plan and session;
   *  the rest show unfolded until their session is complete. */
  const [cardChoice, setCardChoice] = useState<Record<string, boolean>>({});

  const customizing = editing && !workspace.collapsed;
  const layout = windowLayout(profile, viewport, customizing, pinned, practiceOpen, practiceWidth);
  const [topPeek, flashBar] = useEdgeReveal({ near: (e) => e.clientY <= TOP_ZONE, blocked: typing });
  const barShown = profile.tabs === "pinned" || (profile.tabs === "hover" && (topPeek || customizing));
  const [peek, flashSidebar] = useEdgeReveal({
    near: (e, shown) => {
      const distance = rail.side === "left" ? e.clientX : layout.width - e.clientX;
      return distance >= 0 && distance <= (shown ? rail.width : LEFT_ZONE);
    },
    dwellMs: LEFT_DWELL_MS,
    blocked: typing || layout.dockLibrary || (!pinned && rail.mode === "hidden"),
    hold: sidebarBusy,
  });
  const sidebarShown = layout.dockLibrary || peek;

  // The library's Research section: the latest runs, fetched while it shows
  // and again when a run starts or ends.
  const ai = aiSettings(settings.ai);
  const researchOn = ai.enabled && ai.research.enabled;
  const [runs, setRuns] = useState<Dossier[]>([]);
  useEffect(() => {
    const research = sidebarShown && researchOn ? active()?.review()?.research : null;
    if (!research) return;
    const load = () =>
      void research
        .list()
        .then((d) => setRuns([...d].sort((a, b) => b.created.localeCompare(a.created)).slice(0, RECENT_RUNS)))
        .catch(() => {});
    load();
    return research.onChange(load);
  }, [sidebarShown, researchOn, activeId]);

  useEffect(() => {
    // The native window controls remain reachable even with hidden tabs.
    void windows.setChrome(barShown || topPeek).catch(() => {});
  }, [barShown, topPeek]);

  /** Tells Rust what the tabs show, for windows.json, the window title and change events. */
  const report = useCallback(async () => {
    const { tabs, activeId } = cur.current;
    const docs = tabs.map(
      (t) => handles.current.get(t.id)?.snapshot() ?? { path: t.path, caret: t.init.caret, autoName: t.autoName },
    );
    const index = Math.max(0, tabs.findIndex((t) => t.id === activeId));
    await windows.setTabs(docs, index, folderRef.current).catch(() => {});
  }, []);

  useEffect(() => {
    void report();
  }, [tabs, activeId, folder, report]);

  // Remember carets now and then, for restoring the window.
  useEffect(() => {
    const t = setInterval(() => void report(), 10_000);
    return () => clearInterval(t);
  }, [report]);

  const onTabState = useCallback((id: number, st: DocState) => {
    setState((s) => {
      const t = s.tabs.find((t) => t.id === id);
      if (!t || (t.path === st.path && t.autoName === st.autoName)) return s;
      return { ...s, tabs: s.tabs.map((t) => (t.id === id ? { ...t, path: st.path, autoName: st.autoName } : t)) };
    });
  }, []);

  const onTyping = useCallback(() => {
    setTyping(true);
    if (typingTimer.current) clearTimeout(typingTimer.current);
    typingTimer.current = setTimeout(() => setTyping(false), TYPING_IDLE_MS);
  }, []);

  const select = useCallback(
    (id: number, fromKeyboard = false) => {
      setState((s) => (s.tabs.some((t) => t.id === id) ? { ...s, activeId: id } : s));
      // Switching from the keyboard shows the bar briefly, so the writer sees where they are.
      if (fromKeyboard) flashBar();
    },
    [flashBar],
  );

  const newTab = useCallback(() => {
    const t = makeTab(UNTITLED);
    setState((s) => {
      const at = s.tabs.findIndex((x) => x.id === s.activeId) + 1;
      return { tabs: [...s.tabs.slice(0, at), t, ...s.tabs.slice(at)], activeId: t.id };
    });
    flashBar();
  }, [flashBar]);

  /** Shows each document: selects the tab that has it, or opens it in a new tab after the current one. */
  const openPaths = useCallback((paths: string[]) => {
    let { tabs, activeId } = cur.current;
    for (const path of paths) {
      const open = tabs.find((t) => t.path === path);
      if (open) {
        activeId = open.id;
        continue;
      }
      const t = makeTab({ path, caret: 0, autoName: false });
      const at = tabs.findIndex((x) => x.id === activeId);
      // An empty untitled tab in front gives way to the document instead of piling up.
      const replace = tabs[at] && handles.current.get(tabs[at].id)?.blank();
      tabs = replace ? tabs.map((x, i) => (i === at ? t : x)) : [...tabs.slice(0, at + 1), t, ...tabs.slice(at + 1)];
      activeId = t.id;
    }
    setState({ tabs, activeId });
  }, []);

  /** Removes a tab without saving it. The window always keeps a tab: the
   *  last one gives way to a new, untitled one. */
  const dropTab = useCallback((id: number) => {
    setState((s) => {
      const i = s.tabs.findIndex((t) => t.id === id);
      if (i < 0) return s;
      const rest = s.tabs.filter((t) => t.id !== id);
      const tabs = rest.length ? rest : [makeTab(UNTITLED)];
      const activeId = s.activeId === id ? tabs[Math.min(i, tabs.length - 1)].id : s.activeId;
      return { tabs, activeId };
    });
  }, []);

  /** Closes a tab after saving it. Closing the only tab closes the window
   *  when that tab is empty and untitled, and otherwise leaves an untitled tab. */
  const closeTab = useCallback(async (id: number) => {
    const h = handles.current.get(id);
    await h?.save();
    if (h?.snapshot().unsaved != null) {
      setState((s) => ({ ...s, activeId: id }));
      h.showError("Choose which text to keep before closing this tab.");
      return;
    }
    const { tabs } = cur.current;
    if (tabs.length === 1 && tabs[0].id === id && h?.blank()) {
      await getCurrentWindow().close();
      return;
    }
    dropTab(id);
  }, [dropTab]);

  const importFiles = useCallback(
    async (paths: string[]) => {
      if (!paths.length) return;
      try {
        openPaths(await library.import(paths, folderRef.current));
      } catch (e) {
        active()?.showError(errorMessage(e));
      }
    },
    [openPaths],
  );

  const saveAll = useCallback(async () => {
    await Promise.all([...handles.current.values()].map((h) => h.save()));
  }, []);

  // Events from Rust.
  useEffect(() => {
    const take = () =>
      void windows
        .takeOpenRequests()
        .then((paths) => paths.length && openPaths(paths))
        .catch(() => {});
    const subs = [
      onSettingsChanged(receive),
      // Requests made before this window loaded wait in Rust; read them once subscribed.
      onOpenRequests(take).then((un) => (take(), un)),
      onAppWillQuit(async () => {
        await saveAll();
        await report();
        await windows.readyToQuit();
      }),
      // Closing a window saves every tab; one whose text can't be saved keeps the window open.
      getCurrentWindow().onCloseRequested(async (e) => {
        await saveAll();
        const stuck = cur.current.tabs.find((t) => handles.current.get(t.id)?.snapshot().unsaved != null);
        if (stuck) {
          e.preventDefault();
          setState((s) => ({ ...s, activeId: stuck.id }));
          handles.current.get(stuck.id)?.showError("Choose which text to keep before closing this window.");
        }
      }),
      onMenuAction((action) => runAction(action)),
      getCurrentWebview().onDragDropEvent((e) => {
        if (e.payload.type !== "drop") return;
        // Images go into the document, copied next to it; Markdown files are imported.
        const images = e.payload.paths.filter((p) => IMAGE_FILE.test(p));
        void importFiles(e.payload.paths.filter((p) => !IMAGE_FILE.test(p)));
        if (images.length) void active()?.insertImages(images);
      }),
    ];
    // macOS keeps ⌃Tab for moving focus, so the menu's ⌃Tab and ⌃⇧Tab never
    // fire; the window catches them itself, and on Linux too, where GTK
    // menus don't take Tab shortcuts. WebKitGTK names Shift-Tab
    // "ISO_Left_Tab", so the key is matched by its code.
    const keys = (e: KeyboardEvent) => {
      if (e.ctrlKey && !e.metaKey && !e.altKey && (e.key === "Tab" || e.code === "Tab")) {
        e.preventDefault();
        runAction(e.shiftKey ? "previous-tab" : "next-tab");
      }
    };
    window.addEventListener("keydown", keys, true);
    function runAction(action: string) {
      const h = active();
      const current = viewState.current;
      // Never apply formatting or file actions to a draft behind the inspector.
      const switching = action === "next-tab" || action === "previous-tab" || action.startsWith("select-tab:");
      if (!switching && current.editing && document.activeElement?.closest("[data-customize]")) return;
      switch (action) {
        case "new-tab":
          return newTab();
        case "close-tab":
          return void closeTab(cur.current.activeId);
        case "next-tab":
        case "previous-tab": {
          const { tabs, activeId } = cur.current;
          const i = tabs.findIndex((t) => t.id === activeId);
          const step = action === "next-tab" ? 1 : -1;
          return select(tabs[(i + step + tabs.length) % tabs.length].id, true);
        }
        case "save":
          return void h?.save().then(report);
        case "reset-workspace":
          if (!current.editing) resetOverrides();
          return;
        case "toggle-library":
          if (!current.pinned) flashSidebar();
          return setPinned(!current.pinned);
        case "toggle-outline":
          return setOutline(!current.outline);
        case "toggle-practice":
          return practiceOpenRef.current ? setPracticeOpen(false) : openPractice();
        case "search-library":
          flashSidebar();
          return setFocusSearch((n) => n + 1);
        case "import":
          return void library.chooseImportFiles().then(importFiles);
        case "move":
        case "new-folder":
          flashSidebar();
          return setRequest({ action, nonce: Date.now() });
        case "trash": {
          const p = cur.current.tabs.find((t) => t.id === cur.current.activeId)?.path;
          if (p) void files.trash(p).catch((e) => h?.showError(errorMessage(e)));
          return;
        }
        case "find":
        case "find-replace":
        case "find-next":
        case "find-previous":
          return h?.find(action);
        case "focus-mode":
          return void settingsApi.set({ writing: { focus: !settings.writing.focus } });
        case "typewriter-mode":
          return void settingsApi.set({ writing: { typewriter: !settings.writing.typewriter } });
        case "style-check":
          return h?.toggleMode("styleCheck");
        case "syntax-highlight":
          return h?.toggleMode("syntax");
        case "text-bigger":
        case "text-smaller": {
          const delta = action === "text-bigger" ? 1 : -1;
          if (current.profile.appearance.fontSize !== null) {
            setZoom((z) => Math.max(12, Math.min(32, current.size + z + delta)) - current.size);
          } else if (current.size + delta >= 12 && current.size + delta <= 32) {
            void settingsApi.set({ writing: { size: current.size + delta } });
          }
          return;
        }
        default:
          if (action.startsWith("select-tab:")) {
            const { tabs } = cur.current;
            const n = action.slice("select-tab:".length);
            const t = n === "last" ? tabs[tabs.length - 1] : tabs[Number(n) - 1];
            if (t) select(t.id, true);
          } else if (action.startsWith("format:")) {
            h?.format(action.slice("format:".length));
          } else if (action.startsWith("syntax-part:")) {
            // Choosing what to color turns Syntax Highlight on, so the choice shows.
            const part = action.slice("syntax-part:".length) as SyntaxPart;
            const parts = settings.writing.syntaxParts;
            void settingsApi.set({ writing: { syntaxParts: parts.includes(part) ? parts.filter((p) => p !== part) : [...parts, part] } });
            if (!h?.modes()?.syntax) h?.toggleMode("syntax");
          }
      }
    }
    const blur = () => void saveAll();
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("blur", blur);
      window.removeEventListener("keydown", keys, true);
      subs.forEach((p) => void p.then((un) => un()));
    };
  }, [receive, resetOverrides, closeTab, flashSidebar, importFiles, newTab, openPaths, report, saveAll, select, settings.writing.size, settings.writing.syntaxParts, settings.writing.focus, settings.writing.typewriter]);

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

  // The View menu's checkmarks follow this window while it is focused.
  useEffect(() => {
    const sync = () => {
      const m = active()?.modes();
      void windows
        .setMenuChecks({
          "toggle-library": pinned,
          "toggle-outline": outline,
          "toggle-practice": practiceOpen,
          "focus-mode": settings.writing.focus,
          "typewriter-mode": settings.writing.typewriter,
          "style-check": !!m?.styleCheck,
          "syntax-highlight": !!m?.syntax,
          ...Object.fromEntries(SYNTAX_PARTS.map((p) => [`syntax-part:${p}`, settings.writing.syntaxParts.includes(p)])),
        })
        .catch(() => {});
    };
    if (document.hasFocus()) sync();
    window.addEventListener("focus", sync);
    return () => window.removeEventListener("focus", sync);
  }, [pinned, outline, practiceOpen, modesVersion, activeId, settings]);

  // Theme, applied to the whole window.
  useEffect(() => {
    if (theme === "system") delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = theme;
  }, [theme]);

  const selectFolder = (path: string) => {
    setFolder(path);
    handles.current.forEach((h) => h.setFolder(path));
  };

  // New documents follow their folder when it is renamed, and go to the
  // library's top level when it goes to the Trash.
  const libraryRef = useRef(settings.library.folder);
  libraryRef.current = settings.library.folder;
  useEffect(() => {
    const un = onDocumentMoved((from, to) => {
      const f = folderRef.current;
      if (f !== from && !f.startsWith(`${from}/`)) return;
      selectFolder(to === null ? libraryRef.current : to + f.slice(from.length));
    });
    return () => void un.then((f) => f());
  }, []);

  const openFromSidebar = (path: string, newWindow: boolean) => {
    const open = cur.current.tabs.find((t) => t.path === path);
    if (open && !newWindow) return select(open.id);
    // Rust selects the tab if another window has it, or sends it back here as a new tab.
    void windows.open(path, null, newWindow).catch((e) => active()?.showError(errorMessage(e)));
  };

  const activePath = tabs.find((t) => t.id === activeId)?.path ?? null;

  // Practice drafts start in the library's Practice folder; until a tab shows
  // one, or Practice opens, the window doesn't ask for the active practice.
  const practiceFolder = `${settings.library.folder}/Practice/`;
  const wantPractice = practiceOpen || tabs.some((t) => t.path?.startsWith(practiceFolder));
  const practiceNeeded = wantPractice || practiceState !== undefined;
  useEffect(() => {
    if (!practiceNeeded) return;
    // Ask once listening, and let any change heard meanwhile win over the
    // answer, so a draft renamed as it opens isn't matched by its old path.
    let heard = false;
    const un = onPracticeChanged((p) => {
      heard = true;
      setPracticeState(p);
    });
    void un
      .then(() => practiceApi.get())
      .then((p) => !heard && setPracticeState(p), () => {});
    return () => void un.then((f) => f());
  }, [practiceNeeded]);
  const cardKey = (n: number) => `${practiceState?.plan.title}\n${n}`;
  const showCard = (n: number, show: boolean) => setCardChoice((c) => ({ ...c, [cardKey(n)]: show }));

  /** Practice and the review panels share one slot, regardless of side. */
  const openPractice = () => {
    handles.current.forEach((h) => h.review()?.closePanels());
    setPracticeOpen(true);
  };

  const openForPractice = async (path: string) => {
    const open = cur.current.tabs.find((t) => t.path === path);
    if (open) return select(open.id);
    await windows.open(path, null, false);
  };

  return (
    <>
      <div className="still-shell relative flex h-screen bg-paper text-ink"
        style={{ ...workspaceStyle(profile), marginRight: layout.inset }}>
        <TabBar
          tabs={tabs.map((t) => ({ id: t.id, title: titleOf(t.path) }))}
          activeId={activeId}
          shown={barShown}
          onSelect={(id) => select(id)}
          onClose={(id) => void closeTab(id)}
          onNew={newTab}
        />
        <div
          inert={!sidebarShown}
          data-workspace-panel="library"
          data-side={rail.side}
          data-dock={layout.dockLibrary}
          data-shown={sidebarShown}
          style={{ width: rail.width, order: order(rail.side, 1) }}
        >
          <Sidebar
            current={activePath}
            folder={folder}
            onSelectFolder={selectFolder}
            onNewPage={(f) => {
              selectFolder(f);
              newTab();
            }}
            onOpen={openFromSidebar}
            focusSearch={focusSearch}
            request={request}
            onError={(m) => active()?.showError(m)}
            onBusyChange={setSidebarBusy}
            onPractice={openPractice}
            onCustomize={workspace.open}
            research={
              researchOn
                ? {
                    runs,
                    onOpen: (id) => active()?.review()?.research.open(id),
                    onAction: (action) => active()?.review()?.action(action),
                  }
                : null
            }
          />
        </div>
        {tabs.map((t) => (
          <DocumentTab
            key={t.id}
            ref={(h) => {
              if (h) handles.current.set(t.id, h);
              else handles.current.delete(t.id);
            }}
            id={t.id}
            init={t.init}
            folder={folder}
            settings={settings}
            active={t.id === activeId}
            typing={typing}
            outline={outline}
            workspace={profile}
            preview={customizing}
            available={layout.page}
            zoom={editing || profile.appearance.fontSize === null ? 0 : zoom}
            untitledKey={`untitled:${LABEL}:${t.id}`}
            onState={onTabState}
            onGone={dropTab}
            onTyping={onTyping}
            onModes={() => setModesVersion((n) => n + 1)}
            exercise={(() => {
              const ex = practiceState && t.path ? exerciseAt(practiceState, t.path) : null;
              return ex && { ...ex, shown: cardChoice[cardKey(ex.number)] ?? !ex.complete };
            })()}
            onShowExercise={showCard}
            onPractice={openPractice}
            onSidePanel={() => setPracticeOpen(false)}
            onOpenPath={(path) => void openForPractice(path).catch((e) => active()?.showError(errorMessage(e)))}
            practiceOpen={practiceOpen}
          />
        ))}
        {practiceOpen && (
          <Suspense fallback={null}>
            <PracticePanel
              settings={settings}
              width={practiceWidth}
              side={practiceLayout.side}
              docked={layout.dockPractice}
              available={layout.width}
              onResize={editing ? undefined : setPracticeOverride}
              onWidth={(w) => {
                if (!editing && workspace.book.active === null) {
                  defaultPracticeWidth.current = w;
                  void windows.setPracticeWidth(w).catch(() => {});
                }
              }}
              onClose={() => setPracticeOpen(false)}
              onOpen={openForPractice}
              onShowExercise={(n) => showCard(n, true)}
              draft={(path) => {
                const t = cur.current.tabs.find((x) => x.path === path);
                const h = t && handles.current.get(t.id);
                return h ? { practiceText: h.practiceText, showQuote: h.showQuote } : null;
              }}
            />
          </Suspense>
        )}
      </div>
      {editing && (
        <Suspense fallback={null}>
          <Customize controller={workspace} aiEnabled={ai.enabled} writing={settings.writing} />
        </Suspense>
      )}
    </>
  );
}
