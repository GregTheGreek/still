import { useEffect, useMemo, useRef, useState } from "react";
import { errorMessage, isCommandError, settings as settingsApi, workspaces, type Settings } from "../platform/commands";
import { onMenuAction } from "../platform/events";
import { current, EMPTY, readWorkspaces, type Workspaces } from "./model";

// A slow settings broadcast (e.g. moving a library) can arrive *after* a
// newer workspace save. Only the workspaces portion has its own revision.
export function mergeSettings(previous: Settings, next: Settings): Settings {
  const revision = (raw: unknown) => raw && typeof raw === "object" && "revision" in raw && typeof raw.revision === "number" ? raw.revision : 0;
  return revision(previous.workspaces) > revision(next.workspaces) ? { ...next, workspaces: previous.workspaces } : next;
}

interface Edit {
  before: Workspaces[];
  now: Workspaces;
  after: Workspaces[];
  group?: string;
  at?: number;
}

/** The draft belongs to this window, including its own undo stack. It's not
 * a settings patch: no broadcasts or disk writes until Save & apply. */
export function useWorkspace(settings: Settings, receive: (s: Settings) => void, focus: () => void, notify: (error: string) => void) {
  const stored = useMemo(() => {
    try {
      return { book: readWorkspaces(settings.workspaces), error: "" };
    } catch (e) {
      return { book: EMPTY, error: `Using Still's default layout. Saved workspaces couldn't be read: ${errorMessage(e)}` };
    }
  }, [settings.workspaces]);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const writing = useRef(false);
  const book = edit?.now ?? stored.book;
  const profile = current(book);
  const stale = book.revision !== stored.book.revision;

  const open = () => {
    if (writing.current) return;
    setCollapsed(false);
    if (!edit) {
      setEdit({ before: [], now: stored.book, after: [] });
      setError("");
    }
  };
  const close = () => {
    if (writing.current) return;
    setEdit(null);
    setError("");
    focus();
  };
  const change = (next: Workspaces, group?: string) => {
    if (writing.current) return;
    const now = Date.now();
    setEdit((e) => {
      if (!e || next === e.now) return e;
      const merge = group && group === e.group && now - (e.at ?? 0) < 600;
      return { before: merge ? e.before : [...e.before.slice(-39), e.now], now: next, after: [], group, at: now };
    });
    setError("");
  };
  const history = (back: boolean) => {
    if (writing.current) return;
    setEdit((e) => {
      if (!e) return null;
      const { now, before, after } = e;
      if (back && before.length) return { now: before[before.length - 1], before: before.slice(0, -1), after: [now, ...after] };
      if (!back && after.length) return { now: after[0], before: [...before, now], after: after.slice(1) };
      return e;
    });
    setError("");
  };
  const save = async (next: Workspaces) => {
    if (writing.current || stored.error || stale) return;
    writing.current = true;
    setBusy(true);
    try {
      receive(await workspaces.save(readWorkspaces(next)));
      setEdit(null);
      setError("");
      focus();
    } catch (e) {
      // The event might have fired before this window subscribed.
      if (isCommandError(e, "Conflict")) await settingsApi.get().then(receive, () => {});
      if (edit) setError(errorMessage(e));
      else notify(errorMessage(e));
    } finally {
      writing.current = false;
      setBusy(false);
    }
  };
  const menu = useRef<(action: string) => void>(() => {});
  menu.current = (action) => {
    if (action === "customize-still") open();
    if (action === "reset-workspace") {
      if (stored.error) return notify(stored.error);
      if (edit) {
        setCollapsed(false);
        change({ ...book, active: null });
      } else if (book.active !== null) void save({ ...book, active: null });
    }
  };
  useEffect(() => {
    const listener = onMenuAction((id) => menu.current(id));
    return () => void listener.then((off) => off());
  }, []);

  const blocked = stored.error || (stale ? "Workspaces changed in another window. Export your preview or cancel and reopen before saving." : "");
  return {
    book, profile, open, close, change, editing: !!edit, collapsed, setCollapsed,
    canUndo: !!edit?.before.length, canRedo: !!edit?.after.length, history,
    save: () => save(book), busy, error: blocked || error, setError, blocked: !!blocked,
  };
}
export type WorkspaceController = ReturnType<typeof useWorkspace>;
