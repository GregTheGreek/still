// One tab of a document window (ARCHITECTURE.md sections 2, 5 and 6): its
// document session, its editor, the bars for changes made on disk, and the
// status line. Every tab stays mounted, so each keeps its own undo history;
// only the tab in front is shown. Saving rules live in document.ts.

import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import {
  adoptFeedback,
  errorMessage,
  files,
  links,
  style,
  type Settings,
  type TabDoc,
} from "../platform/commands";
import { onDocumentChangedOnDisk, onDocumentMoved } from "../platform/events";
import { DocumentSession, type DocState } from "./document";
import { FindBar, type FindAction, type FindRequest } from "./FindBar";
import { FormatBar } from "./FormatBar";
import { Outline } from "./Outline";
import { PageAiSwitch, StatusLine, count, type Counts } from "./StatusLine";
import { createEditor, readingEaseLabel, type Editor, type OutlineItem } from "../editor/editor-handle";
import type { Modes } from "../editor/modes";
import type { PracticeMargin, ReviewSession } from "../review";
import { locateOwnNotes } from "../review/own-notes";
import { TextSelection } from "prosemirror-state";
import { useReview } from "./useReview";
import { keys } from "../platform/system";
import type { ShownExercise } from "../practice/api";

/** Characters per line. The column adds its padding (px-6) and the editor's
 *  heading gutters (1.5rem each side) so the text itself gets the full measure. */
const WIDTHS = { narrow: "calc(60ch + 6rem)", medium: "calc(72ch + 6rem)", wide: "calc(90ch + 6rem)" } as const;
const FONTS = { mono: "font-mono", sans: "font-sans", serif: "font-serif" } as const;

/** What the window asks of a tab. */
export interface TabHandle {
  save(): Promise<void>;
  /** What windows.json keeps for this tab, including text a conflict kept from saving. */
  snapshot(): TabDoc;
  /** An untitled tab nothing has been typed into, which an opened document may replace. */
  blank(): boolean;
  modes(): Modes | undefined;
  toggleMode(key: "styleCheck" | "syntax"): void;
  format(name: string): void;
  find(action: FindAction): void;
  insertImages(paths: string[]): Promise<void>;
  setFolder(path: string): void;
  showError(message: string): void;
  focus(): void;
  /** The tab's AI review session, while AI is on and it has loaded. */
  review(): ReviewSession | null;
  /** The page's plain text and the selected text, for Practice feedback. */
  practiceText(): { text: string; selection: string | null };
  /** Selects the passage a Practice note quotes; false when it is gone. */
  showQuote(note: { quote: string; before: string; after: string }): boolean;
}

export interface TabProps {
  id: number;
  init: TabDoc;
  folder: string;
  settings: Settings;
  active: boolean;
  typing: boolean;
  /** Whether the outline shows beside the text (View › Outline). */
  outline: boolean;
  /** The AI feedback key before the first save: "untitled:<window label>:<tab id>". */
  untitledKey: string;
  onState(id: number, state: DocState): void;
  /** The window closes the tab without saving: its document went to the Trash with
   *  nothing left to save, or the writer chose to close it without saving. */
  onGone(id: number): void;
  /** The writer typed; the window hides its chrome. */
  onTyping(): void;
  /** A mode changed, for the View menu's checkmarks. */
  onModes(): void;
  /** The Practice exercise this page is a draft for, unfolded above it or folded into one line. */
  exercise?: (ShownExercise & { shown: boolean }) | null;
  /** Unfolds or folds away the exercise card for a session. */
  onShowExercise?(number: number, show: boolean): void;
  /** Opens the Practice panel. */
  onPractice?(): void;
  /** Opens a document in another tab: the earlier draft an exercise builds on. */
  onOpenPath?(path: string): void;
  /** The review layer opened the research panel or the activity log. */
  onSidePanel?(): void;
  /** This draft's Practice review, for the margin. */
  practiceReview?: PracticeMargin | null;
  /** The Practice panel is open in this window. */
  practiceOpen?: boolean;
  ref?: Ref<TabHandle>;
}

export function DocumentTab(props: TabProps) {
  const { id, init, settings, active, untitledKey } = props;
  const [doc, setDoc] = useState<DocState>({ path: init.path, autoName: init.autoName, notice: null });
  const [counts, setCounts] = useState<{ counts: Counts; selection: boolean; readability?: number }>({ counts: count(""), selection: false });
  const [error, setError] = useState<string | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [findRequest, setFindRequest] = useState<FindRequest | null>(null);
  const [outline, setOutline] = useState<{ items: OutlineItem[]; current: number }>({ items: [], current: -1 });
  const session = useRef<DocumentSession | null>(null);
  const surface = useRef<Editor | null>(null);
  const mount = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  latest.current = props;

  const updateOutline = useCallback(() => {
    const ed = surface.current;
    if (!ed || ed.view.isDestroyed || !latest.current.outline) return;
    const items = ed.outline();
    const caret = ed.caret();
    let current = -1;
    while (current + 1 < items.length && items[current + 1].pos < caret) current++;
    setOutline((o) => (o.items === items && o.current === current ? o : { items, current }));
  }, []);

  const updateCounts = useCallback(() => {
    const stats = surface.current?.stats();
    if (stats) setCounts({ counts: { words: stats.words, characters: stats.characters }, selection: stats.selection, readability: stats.readability });
    updateOutline();
  }, [updateOutline]);

  useEffect(() => {
    if (props.outline && editor) updateOutline();
  }, [props.outline, editor, updateOutline]);

  // Create the session and the editor once.
  useEffect(() => {
    // Until its first save, an untitled document's feedback is kept under
    // this tab's key; the save hands it to the new path (section 9).
    let untitled = init.path === null;
    const s = new DocumentSession(files, { path: init.path, autoName: init.autoName, folder: props.folder }, (st) => {
      if (untitled && st.path) {
        untitled = false;
        void adoptFeedback(untitledKey, st.path).catch((e) => setError(errorMessage(e)));
      }
      setDoc(st);
      latest.current.onState(id, st);
    });
    session.current = s;
    const surf = createEditor(mount.current!, {
      smartPunctuation: () => latest.current.settings.writing.smartPunctuation,
      openLink: (href) => void links.open(href).catch((e) => setError(errorMessage(e))),
      checkStyle: (text) => style.check(text),
      highlightSyntax: (text) => style.highlight(text),
      resolveImage(src) {
        const docPath = session.current?.path;
        const base = docPath ? docPath.slice(0, docPath.lastIndexOf("/")) : session.current?.folder;
        return base && !src.startsWith("/") ? convertFileSrc(`${base}/${src}`) : convertFileSrc(src);
      },
      onChange(text, typed) {
        session.current?.edit(text);
        // Only keys count as typing: a format bar button or an AI edit doesn't hide the chrome.
        if (typed) latest.current.onTyping();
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
        s.moved(null);
        return "";
      })
      .then((text) => {
        // StrictMode and fast tab changes can destroy this editor before the file arrives.
        if (disposed) return;
        if (init.unsaved) s.restoreUnsaved(init.unsaved);
        surf.setText(init.unsaved ?? text, init.caret);
        updateCounts();
      })
      .catch((e) => !disposed && setError(errorMessage(e)))
      .finally(() => !disposed && latest.current.active && surf.focus());
    return () => {
      disposed = true;
      void s.save();
      s.dispose();
      setEditor(null);
      surf.destroy();
    };
    // The tab's document is fixed at creation; the window gives an opened document a new tab.
  }, [init]);

  useEffect(() => {
    // StrictMode replays this effect after the editor's own cleanup destroyed it.
    if (!editor || editor.view.isDestroyed) return;
    editor.setModes({
      focus: settings.writing.focus,
      typewriter: settings.writing.typewriter,
      focusUnit: settings.writing.focusUnit,
      typewriterHeight: settings.writing.typewriterHeight,
      cursor: settings.writing.cursor,
      syntaxParts: settings.writing.syntaxParts,
    });
  }, [editor, settings.writing.focus, settings.writing.typewriter, settings.writing.focusUnit, settings.writing.typewriterHeight, settings.writing.cursor, settings.writing.syntaxParts]);

  // The tab coming to the front takes the keyboard.
  useEffect(() => {
    if (active && editor && !editor.view.isDestroyed) editor.focus();
  }, [active, editor]);

  const { session: review, page } = useReview(
    editor,
    settings,
    {
      key: doc.path ?? untitledKey,
      title: () => editor?.blocks()[0]?.markdown.replace(/^#+\s*/, "").slice(0, 80) ?? "",
      folder: () => settings.library.folder,
      active: () => latest.current.active,
      onPanelOpen: () => latest.current.onSidePanel?.(),
      practice: props.practiceReview,
      practiceOpen: props.practiceOpen,
    },
    setError,
  );

  // Changes made on disk, and renames and moves made through Still.
  useEffect(() => {
    const subs = [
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
      onDocumentMoved((from, to) => {
        const s = session.current;
        if (!s?.path) return;
        // Moving the document, or a folder holding it, to the Trash closes its
        // tab, unless the tab has text the file never got.
        if (to === null && (s.path === from || s.path.startsWith(`${from}/`))) {
          if (s.dirty) s.moved(null);
          else latest.current.onGone(id);
        } else if (to !== null && (s.path === from || s.path.startsWith(`${from}/`))) {
          // The document, or a folder holding it, was renamed or moved.
          s.moved(to + s.path.slice(from.length));
        }
      }),
    ];
    return () => subs.forEach((p) => void p.then((un) => un()));
  }, [updateCounts]);

  useImperativeHandle(
    props.ref,
    (): TabHandle => ({
      save: async () => {
        await session.current?.save();
      },
      snapshot: () => {
        const s = session.current;
        return {
          path: s?.path ?? null,
          caret: surface.current?.caret() ?? 0,
          autoName: s?.autoName ?? false,
          unsaved: s?.unsavedText() ?? null,
        };
      },
      blank: () => !session.current?.path && !session.current?.current().trim(),
      modes: () => surface.current?.modes(),
      toggleMode(key) {
        const ed = surface.current;
        if (ed) ed.setModes({ [key]: !ed.modes()[key] });
        latest.current.onModes();
        updateCounts();
      },
      format: (name) => surface.current?.format(name),
      find: (action) => setFindRequest({ action, nonce: Date.now() }),
      async insertImages(paths) {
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
      },
      setFolder(path) {
        if (session.current) session.current.folder = path;
      },
      showError: setError,
      focus: () => surface.current?.focus(),
      review,
      practiceText() {
        const view = surface.current?.view;
        if (!view) return { text: "", selection: null };
        const { doc, selection } = view.state;
        const text = doc.textBetween(0, doc.content.size, "\n\n");
        return { text, selection: selection.empty ? null : doc.textBetween(selection.from, selection.to, "\n\n") || null };
      },
      showQuote(note) {
        const view = surface.current?.view;
        if (!view) return false;
        const found = locateOwnNotes(view.state.doc, [note])[0];
        if (!found) return false;
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, found.from, found.to)).scrollIntoView());
        view.focus();
        return true;
      },
    }),
    [],
  );

  const notice = doc.notice;
  const w = settings.writing;

  return (
    <main
      role="tabpanel"
      aria-hidden={!active}
      className={`relative min-w-0 flex-1 flex-col ${active ? "flex" : "hidden"}`}
    >
      <div data-tauri-drag-region className="h-11 shrink-0" />
      <FindBar editor={editor} request={findRequest} typing={props.typing} options={settings.find} />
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
          <BarButton onClick={() => props.onGone(id)}>Close without saving</BarButton>
        </Bar>
      )}
      {notice?.kind === "read-only" && <Bar text="This file isn't UTF-8 text, so Still opened it read-only." />}
      {(notice?.kind === "error" || error) && (
        <Bar text={notice?.kind === "error" ? `Couldn't save: ${notice.message}` : error!}>
          {error && <BarButton onClick={() => setError(null)}>Dismiss</BarButton>}
        </Bar>
      )}
      <div className="flex min-h-0 flex-1">
        {props.outline && (
          <Outline
            items={outline.items}
            current={outline.current}
            typing={props.typing}
            onJump={(pos) => surface.current?.jumpTo(pos)}
          />
        )}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {props.exercise && (
            // Above the scrolling text, so it stays in view while the writer
            // types, in typewriter mode too, until they fold it away.
            <ExerciseCard
              exercise={props.exercise}
              width={WIDTHS[w.width]}
              typing={props.typing}
              onShow={(show) => props.onShowExercise?.(props.exercise!.number, show)}
              onPractice={() => props.onPractice?.()}
              onOpen={(path) => props.onOpenPath?.(path)}
            />
          )}
          <div className="page-scroller min-h-0 flex-1 overflow-y-auto">
            <div
              ref={mount}
              style={{ maxWidth: WIDTHS[w.width], fontSize: w.size }}
              className={`mx-auto min-h-full px-6 pb-32 pt-12 leading-[1.6] ${FONTS[w.font]}`}
            />
          </div>
        </div>
      </div>
      <FormatBar editor={editor} typing={props.typing}>
        <StatusLine
          counts={counts.counts}
          selection={counts.selection}
          hidden={props.typing}
          note={null}
          readability={counts.readability === undefined ? undefined : `Readability ${counts.readability}, ${readingEaseLabel(counts.readability)}`}
        />
      </FormatBar>
      <PageAiSwitch ai={page} hidden={props.typing} />
    </main>
  );
}

/** The exercise above the page (section 20). It is not part of the document
 *  and stays while the writer types, until they fold it into one line. */
function ExerciseCard(props: {
  exercise: ShownExercise & { shown: boolean };
  width: string;
  typing: boolean;
  onShow(show: boolean): void;
  onPractice(): void;
  onOpen(path: string): void;
}) {
  const { exercise } = props;
  const quiet = "rounded px-1.5 py-0.5 text-[12px] text-ink-faint hover:bg-ink/10 hover:text-ink";
  const heading = (
    <p className="min-w-0 truncate text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-faint">
      {exercise.label} · {exercise.title}
    </p>
  );
  if (!exercise.shown) {
    // Folded: one quiet line that fades with the rest of the chrome while typing.
    return (
      <section
        aria-label="Practice exercise"
        style={{ maxWidth: props.width }}
        className={`mx-auto w-full shrink-0 px-6 font-sans transition-opacity duration-300 ${props.typing ? "opacity-0" : ""}`}
      >
        <div className="flex items-center justify-between gap-3 border-b border-ink/10 pb-1">
          {heading}
          <div className="flex shrink-0 gap-1">
            <button type="button" className={quiet} onClick={() => props.onShow(true)}>
              Show exercise
            </button>
            <button type="button" className={quiet} title={keys("Open Practice (⌘⇧P)")} onClick={props.onPractice}>
              Practice…
            </button>
          </div>
        </div>
      </section>
    );
  }
  return (
    <section aria-label="Practice exercise" style={{ maxWidth: props.width }} className="mx-auto w-full shrink-0 px-6">
      <div className="flex max-h-[38vh] flex-col rounded-xl border border-ink/10 bg-ink/[0.03] font-sans text-[13px] text-ink/85">
        <div className="flex items-center justify-between gap-3 px-4 pt-2.5">
          {heading}
          <div className="flex shrink-0 gap-1">
            <button type="button" className={quiet} title={keys("Open Practice (⌘⇧P)")} onClick={props.onPractice}>
              Practice…
            </button>
            <button type="button" className={quiet} onClick={() => props.onShow(false)}>
              Hide
            </button>
          </div>
        </div>
        <div className="min-h-0 overflow-y-auto px-4 pb-3">
          {exercise.exercise.split(/\n[ \t]*\n/).map((p, i) => (
            <p key={i} className="mt-1.5 whitespace-pre-line font-serif text-[15px] leading-relaxed">
              {p.trim()}
            </p>
          ))}
          {/* What to look for, before the writer begins: the focus and the
              question, or the question alone when the course gives no focus. */}
          <dl className="mt-2.5 space-y-1 border-t border-ink/10 pt-2 text-[12.5px] leading-snug">
            {exercise.focus && (
              <div className="flex gap-2">
                <dt className="w-16 shrink-0 text-ink-faint">Focus</dt>
                <dd>{exercise.focus}</dd>
              </div>
            )}
            <div className="flex gap-2">
              <dt className="w-16 shrink-0 text-ink-faint">{exercise.focus ? "Question" : "Look for"}</dt>
              <dd>{exercise.reflection}</dd>
            </div>
            {exercise.pinned && (
              <div className="flex gap-2">
                <dt className="w-16 shrink-0 text-ink-faint">Pinned</dt>
                <dd className="italic">{exercise.pinned}</dd>
              </div>
            )}
          </dl>
          {exercise.revisit && (
            <button
              type="button"
              onClick={() => props.onOpen(exercise.revisit!.path)}
              className={`${quiet} mt-2 -ml-1.5 text-ink/70`}
            >
              Open “{exercise.revisit.title}” in another tab
            </button>
          )}
        </div>
      </div>
    </section>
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
