import { useEffect, useRef, useState } from "react";
import { errorMessage, workspaces, type WritingSettings } from "../platform/commands";
import novel from "../../docs/workspaces/novel.json";
import editing from "../../docs/workspaces/editing.json";
import { BarControls, LayoutControls, StyleControls, type Controls } from "./Controls";
import { CUSTOMIZE_WIDTH } from "./layout";
import { current, replaceCurrent, STILL, validateWorkspace, type Workspace, type Workspaces } from "./model";
import { applyOperations, CATALOG, parseJSON } from "./operations";
import type { WorkspaceController } from "./useWorkspace";
import { WidgetEditor } from "./WidgetEditor";
import { WorkspaceChat } from "./WorkspaceChat";
import "./customize.css";

const pages = ["Chat", "Layout", "Style", "Bars", "Widgets"] as const;
type Page = (typeof pages)[number];

export function Customize({ controller: c, aiEnabled, writing }: {
  controller: WorkspaceController; aiEnabled: boolean; writing: WritingSettings;
}) {
  const { profile, book } = c;
  const [page, setPage] = useState<Page>("Chat");
  const [actions, setActions] = useState(false);
  const [name, setName] = useState<string | null>(null);
  const [pending, setPending] = useState("");
  const [notice, setNotice] = useState("");
  const panel = useRef<HTMLElement>(null);
  const sequence = useRef(0);
  const latest = useRef({ aiEnabled, book });
  latest.current = { aiEnabled, book };
  useEffect(() => () => { sequence.current++; }, []);
  useEffect(() => {
    const el = panel.current;
    if (el && !c.collapsed) {
      const input = el.querySelector<HTMLTextAreaElement>(".ws-composer textarea");
      (page === "Chat" && !pending && name === null && input ? input : el).focus({ preventScroll: true });
    }
  }, [c.collapsed]);

  function change(next: Workspaces, group?: string) {
    c.change(next, group);
    setName(null);
    setActions(false);
    setNotice("");
  }
  function edit(create: () => Workspace, copy = false, group?: string) {
    try {
      const next = replaceCurrent(book, create(), copy);
      change(next, group);
      return next;
    } catch (e) {
      c.setError(errorMessage(e));
    }
  }
  const controls: Controls = {
    value: profile,
    update: (patch, group) => edit(() => ({ ...profile, ...patch }), false, group),
  };
  function history(back: boolean) {
    setName(null);
    setActions(false);
    setNotice("");
    c.history(back);
  }
  function preview(text: string) {
    const next = edit(() => applyOperations(profile, text));
    return next && current(next);
  }
  async function run(action: "Suggest" | "Import" | "Export", request = "") {
    const ticket = ++sequence.current;
    setPending(action);
    setActions(false);
    c.setError("");
    setNotice("");
    try {
      if (action === "Suggest" && aiEnabled) {
        // The validated profile has no reference to the editor, settings,
        // other workspaces, session counters, or the writer's open files.
        const result = await workspaces.suggest(request, validateWorkspace(profile), CATALOG);
        if (ticket === sequence.current && latest.current.aiEnabled && latest.current.book === book) return preview(result);
      } else if (action === "Import") {
        const text = await workspaces.import();
        if (text !== null && ticket === sequence.current && latest.current.book === book && edit(() => validateWorkspace(parseJSON(text)), true))
          setNotice("Imported as a new preview. Save to keep it.");
      } else if (action === "Export") {
        if (await workspaces.export(validateWorkspace(profile)) && ticket === sequence.current) setNotice("Workspace exported.");
      }
    } catch (e) {
      if (ticket === sequence.current) c.setError(errorMessage(e));
    } finally {
      if (ticket === sequence.current) setPending("");
    }
  }

  const locked = !!pending || c.busy;
  const renaming = name !== null;
  const examples = book.active === null && (
    <div className="my-2 flex flex-wrap items-center gap-2">
      <span className="ws-hint mr-auto">Try a layout</span>
      {[novel, editing].map((example) => (
        <button type="button" className="ws-button" key={example.name} onClick={() => edit(() => validateWorkspace(example), true)}>
          {example.name}
        </button>
      ))}
    </div>
  );
  return (
    <>
      {c.collapsed && (
        <button type="button" data-customize="" className="ws-resume" onClick={c.open}>Edit preview…</button>
      )}
      <aside ref={panel} data-customize="" hidden={c.collapsed} tabIndex={-1} aria-label="Customize Still"
        style={{ width: CUSTOMIZE_WIDTH }} className="ws-inspector"
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          // Text fields keep the system's own undo, including partially typed input.
          if (!locked && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z" &&
            !(e.target as Element).closest("input, textarea")) {
            e.preventDefault();
            history(!e.shiftKey);
          }
          if (e.key === "Escape") {
            e.stopPropagation();
            if (renaming) setName(null);
            else if (actions) setActions(false);
            else c.setCollapsed(true);
          }
        }}>
        <header className="flex shrink-0 items-center justify-between px-4 pt-3 pb-2" data-tauri-drag-region>
          <h2 className="text-[15px] font-semibold">Customize Still</h2>
          <button type="button" className="ws-quiet" title="Hide controls to see the full window (Esc)" onClick={() => c.setCollapsed(true)}>Preview</button>
        </header>
        <fieldset className="shrink-0 px-4" disabled={locked}>
          {renaming ? (
            <form className="flex min-h-9 items-center gap-1" onSubmit={(e) => {
              e.preventDefault();
              edit(() => ({ ...profile, name: name.trim() }));
            }}>
              <input className="min-w-0 flex-1" type="text" aria-label="Workspace name" autoFocus value={name}
                onFocus={(e) => e.currentTarget.select()} onChange={(e) => setName(e.target.value)} />
              <button className="ws-button" type="submit">Rename</button>
              <button className="ws-quiet" type="button" onClick={() => setName(null)}>Skip</button>
            </form>
          ) : (
            <div className="ws-row">
              <label htmlFor="ws-profile">Workspace</label>
              <select id="ws-profile" aria-label="Workspace" className="min-w-0 flex-1" value={book.active ?? ""}
                onChange={(e) => change({ ...book, active: e.target.value || null })}>
                <option value="">Still · Default</option>
                {book.items.map((w) => <option key={w.name} value={w.name}>{w.name}</option>)}
              </select>
              <button type="button" className="ws-icon" aria-label="Workspace actions" title="Workspace actions" aria-expanded={actions}
                onClick={() => setActions(!actions)}>•••</button>
            </div>
          )}
          {actions && !renaming && (
            <div className="flex flex-wrap justify-between py-1">
              <button type="button" className="ws-quiet" onClick={() => {
                const next = edit(() => profile, true);
                if (next) setName(current(next).name);
              }}>Duplicate</button>
              {book.active !== null && (
                <>
                  <button type="button" className="ws-quiet" onClick={() => { setActions(false); setName(profile.name); }}>Rename</button>
                  <button type="button" className="ws-quiet" onClick={() => change({ ...book, active: null, items: book.items.filter((w) => w.name !== book.active) })}>Delete</button>
                </>
              )}
              <button type="button" className="ws-quiet" onClick={() => void run("Import")}>Import…</button>
              <button type="button" className="ws-quiet" onClick={() => void run("Export")}>Export…</button>
            </div>
          )}
        </fieldset>
        <div role="tablist" aria-label="Customize" className="mx-4 my-3 flex shrink-0 gap-0.5 rounded-lg bg-ink/5 p-0.5"
          onKeyDown={(e) => {
            const i = pages.indexOf(page);
            const index = e.key === "Home" ? 0 : e.key === "End" ? pages.length - 1 :
              e.key === "ArrowLeft" ? (i + pages.length - 1) % pages.length : e.key === "ArrowRight" ? (i + 1) % pages.length : -1;
            if (index === -1) return;
            e.preventDefault();
            setPage(pages[index]);
            e.currentTarget.querySelectorAll("button")[index].focus();
          }}>
          {pages.map((id) => (
            <button type="button" key={id} className="ws-tab" role="tab" id={`ws-tab-${id}`} aria-selected={id === page}
              aria-controls={`ws-panel-${id}`} tabIndex={id === page ? 0 : -1} onClick={() => { setPage(id); setActions(false); }}>{id}</button>
          ))}
        </div>
        {pages.map((id) => (
          <div key={id} role="tabpanel" id={`ws-panel-${id}`} aria-labelledby={`ws-tab-${id}`} hidden={page !== id}
            className="min-h-0 flex-1 overflow-y-auto px-4 pb-3">
            <fieldset disabled={locked || renaming} className={id === "Chat" ? "h-full" : ""}>
              {id === "Chat" && (
                <WorkspaceChat profile={profile} aiEnabled={aiEnabled} sending={pending === "Suggest"}
                  visible={!c.collapsed && page === id} examples={examples} onError={c.setError}
                  suggest={(request) => run("Suggest", request)} preview={preview} />
              )}
              {id === page && id === "Layout" && <>{examples}<LayoutControls {...controls} /></>}
              {id === page && id === "Style" && <StyleControls {...controls} writing={writing} />}
              {id === page && id === "Bars" && <BarControls {...controls} />}
              {id === page && id === "Widgets" && (
                <WidgetEditor widgets={profile.widgets} onChange={(widgets) => {
                  const dock = profile.panels.widgets;
                  const reveal = widgets.length > profile.widgets.length && dock.mode === "hidden";
                  controls.update({ widgets, panels: reveal ? { ...profile.panels, widgets: { ...dock, mode: "pinned" } } : profile.panels });
                }} />
              )}
            </fieldset>
          </div>
        ))}
        <footer className="shrink-0 space-y-2 border-t border-ink/10 px-4 py-3">
          {c.error && <p role="alert" className="ws-error">{c.error}</p>}
          <div role="status" className="ws-hint">
            {pending === "Suggest" ? (
              <>Waiting for your model… <button className="ws-quiet" onClick={() => { sequence.current++; setPending(""); }}>Ignore reply</button></>
            ) : !c.error && (notice || "All edits can be reversed")}
          </div>
          {(c.canUndo || c.canRedo || book.active) && (
            <div className="flex items-center gap-1">
              <button type="button" className="ws-quiet" disabled={locked || !c.canUndo} onClick={() => history(true)}>Undo</button>
              <button type="button" className="ws-quiet" disabled={locked || !c.canRedo} onClick={() => history(false)}>Redo</button>
              <button type="button" className="ws-quiet ml-auto" disabled={locked || renaming || !book.active}
                onClick={() => edit(() => ({ ...STILL, name: profile.name }))}>Reset layout</button>
            </div>
          )}
          <div className="flex gap-2">
            <button type="button" className="ws-button flex-1" disabled={c.busy} onClick={c.close}>Cancel</button>
            <button type="button" className="ws-button ws-primary flex-[2]" disabled={locked || renaming || c.blocked || !c.canUndo} onClick={() => void c.save()}>
              {c.busy ? "Saving…" : "Save & apply"}
            </button>
          </div>
        </footer>
      </aside>
    </>
  );
}
