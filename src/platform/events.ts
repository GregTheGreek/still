// Events from Rust (ARCHITECTURE.md section 6). The AI event is in
// commands.ts next to its types.

import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import type { Settings, UpdateInfo } from "./commands";

/** Sent only to the window showing `path`, when the file changed or vanished on disk. */
export function onDocumentChangedOnDisk(cb: (path: string) => void): Promise<UnlistenFn> {
  return getCurrentWebviewWindow().listen<{ path: string }>("document-changed-on-disk", (e) =>
    cb(e.payload.path),
  );
}

/**
 * A document was renamed or moved through Writer; `to` is null when it went
 * to the Trash. `renamed` is true for a name the writer chose.
 */
export function onDocumentMoved(
  cb: (from: string, to: string | null, renamed: boolean) => void,
): Promise<UnlistenFn> {
  return listen<{ from: string; to: string | null; renamed: boolean }>("document-moved", (e) =>
    cb(e.payload.from, e.payload.to, e.payload.renamed),
  );
}

export function onLibraryChanged(cb: () => void): Promise<UnlistenFn> {
  return listen("library-changed", () => cb());
}

export function onSettingsChanged(cb: (settings: Settings) => void): Promise<UnlistenFn> {
  return listen<Settings>("settings-changed", (e) => cb(e.payload));
}

/**
 * A menu item for the focused window: "save", "import", "rename", "move",
 * "trash", "new-folder", "search-library", "toggle-library", "focus-mode",
 * "typewriter-mode", "text-bigger", "text-smaller", "format:<name>",
 * "new-tab", "close-tab", "next-tab", "previous-tab", "select-tab:<1–8|last>",
 * and "tab:<name>" for the Settings window.
 */
export function onMenuAction(cb: (action: string) => void): Promise<UnlistenFn> {
  return getCurrentWebviewWindow().listen<string>("menu-action", (e) => cb(e.payload));
}

/** Writer asked this window to show documents; read them with `windows.takeOpenRequests`. */
export function onOpenRequests(cb: () => void): Promise<UnlistenFn> {
  return getCurrentWebviewWindow().listen("open-requests", () => cb());
}

/** Writer is quitting: save, report the tabs, then call `windows.readyToQuit`. */
export function onAppWillQuit(cb: () => void): Promise<UnlistenFn> {
  return listen("app-will-quit", () => cb());
}

export function onUpdateAvailable(cb: (info: UpdateInfo) => void): Promise<UnlistenFn> {
  return listen<UpdateInfo>("update-available", (e) => cb(e.payload));
}
