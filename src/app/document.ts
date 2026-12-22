// One window's document on disk: autosave, conflict detection, naming from
// the first line, and changes made by other apps (ARCHITECTURE.md section 5).
// Kept apart from React so the rules can be tested without a window.

import { files, isCommandError, type DocumentFile } from "../platform/commands";

export type Backend = Pick<typeof files, "open" | "save" | "create" | "retitle">;

/** What the window shows above the text, if anything. */
export type Notice =
  | null
  /** The file changed on disk while this window had unsaved edits. */
  | { kind: "conflict" }
  /** The file was deleted or moved away; the text is still here. */
  | { kind: "deleted" }
  | { kind: "read-only" }
  | { kind: "error"; message: string };

export interface DocState {
  path: string | null;
  autoName: boolean;
  notice: Notice;
}

export const AUTOSAVE_MS = 1000;

/** The first line with text, as the file name will use it. */
export function firstLine(text: string): string {
  for (const line of text.split(/\r?\n/)) {
    if (line.trim()) return line;
  }
  return "";
}

export class DocumentSession {
  path: string | null;
  /** True while the file name follows the first line: every library document
   *  does. Files outside the library (writing memory) keep their names. */
  autoName = true;
  notice: Notice = null;
  /** The folder a new document is created in. */
  folder: string;

  private text: string;
  private savedText: string;
  private mtime: number | null = null;
  private readOnly = false;
  /** Set by "Keep mine" and "Save again": write without the mtime check once. */
  private force = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private saving: Promise<void> | null = null;
  private again = false;

  constructor(
    private backend: Backend,
    init: { path: string | null; autoName: boolean; folder: string },
    private onState: (s: DocState) => void,
  ) {
    this.path = init.path;
    this.folder = init.folder;
    this.text = "";
    this.savedText = "";
  }

  get dirty(): boolean {
    return this.text !== this.savedText;
  }

  current(): string {
    return this.text;
  }

  /** Loads the file; returns its text. A file whose name no longer matches
   *  its first line, such as one edited elsewhere, is renamed now. */
  async load(): Promise<string> {
    if (!this.path) return "";
    this.apply(await this.backend.open(this.path));
    if (!this.readOnly && this.text.trim()) {
      try {
        await this.retitle(this.text);
      } catch {
        // Keep the old name; the next save tries again.
      }
      this.emit();
    }
    return this.text;
  }

  /** Renames the file after the first line of `text`, unless it is outside the library. */
  private async retitle(text: string) {
    if (!this.autoName || this.path === null) return;
    try {
      this.path = await this.backend.retitle(this.path, firstLine(text));
    } catch (e) {
      if (!isCommandError(e, "OutsideLibrary")) throw e;
      this.autoName = false;
    }
  }

  private apply(doc: DocumentFile) {
    this.path = doc.path;
    this.text = this.savedText = doc.text;
    this.mtime = doc.mtime;
    this.readOnly = doc.readOnly;
    this.notice = doc.readOnly ? { kind: "read-only" } : null;
    this.emit();
  }

  private emit() {
    this.onState({ path: this.path, autoName: this.autoName, notice: this.notice });
  }

  /** The editor's text changed. Saves after a second's pause. */
  edit(text: string) {
    this.text = text;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.save(), AUTOSAVE_MS);
  }

  /** Saves now if anything changed. Safe to call repeatedly. */
  async save(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.saving) {
      this.again = true;
      return this.saving;
    }
    this.saving = this.write().finally(() => {
      this.saving = null;
    });
    await this.saving;
    if (this.again) {
      this.again = false;
      await this.save();
    }
  }

  private async write(): Promise<void> {
    if (this.readOnly || !this.dirty) return;
    if (this.notice?.kind === "conflict" || this.notice?.kind === "deleted") return;
    const text = this.text;
    try {
      if (this.path === null) {
        // Nothing is written until the writer types something.
        if (!text.trim()) return;
        this.path = await this.backend.create(this.folder, firstLine(text));
        this.mtime = null;
        this.force = true;
      } else {
        await this.retitle(text);
      }
      const { mtime } = await this.backend.save(this.path, text, this.force ? null : this.mtime);
      this.force = false;
      this.mtime = mtime;
      this.savedText = text;
      if (this.notice?.kind === "error") this.notice = null;
    } catch (e) {
      if (isCommandError(e, "Conflict")) {
        this.notice = { kind: "conflict" };
      } else if (isCommandError(e, "NotFound")) {
        this.notice = { kind: "deleted" };
      } else {
        this.notice = { kind: "error", message: isCommandError(e) ? e.message : String(e) };
      }
    }
    this.emit();
  }

  /** The file changed or vanished on disk. Returns new text to show, or null. */
  async changedOnDisk(): Promise<string | null> {
    if (!this.path) return null;
    let doc: DocumentFile;
    try {
      doc = await this.backend.open(this.path);
    } catch (e) {
      if (isCommandError(e, "NotFound") || isCommandError(e, "OutsideLibrary")) {
        this.notice = { kind: "deleted" };
        this.emit();
      }
      return null;
    }
    // Our own save: nothing to do.
    if (doc.mtime === this.mtime || doc.text === this.text) {
      this.mtime = doc.mtime;
      this.savedText = doc.text;
      return null;
    }
    if (this.dirty) {
      this.notice = { kind: "conflict" };
      this.emit();
      return null;
    }
    this.apply(doc);
    return doc.text;
  }

  /** Text this window couldn't save, for keeping across a quit. */
  unsavedText(): string | null {
    const blocked = this.notice?.kind === "conflict" || this.notice?.kind === "deleted";
    return blocked && this.dirty ? this.text : null;
  }

  /** Brings back text kept at the last quit, with the conflict bar. */
  restoreUnsaved(text: string) {
    if (text === this.text) return;
    this.text = text;
    if (this.notice?.kind !== "deleted") this.notice = { kind: "conflict" };
    this.emit();
  }

  /** "Keep mine": overwrite the file with this window's text. */
  async keepMine() {
    this.notice = null;
    this.force = true;
    this.savedText = "\u0000"; // make the next save write even if the text is unchanged
    this.emit();
    await this.save();
  }

  /** "Use the file on disk": drop this window's edits. */
  async useDisk(): Promise<string> {
    this.notice = null;
    return this.load();
  }

  /** "Save again" after the file was deleted or moved away. */
  async saveAgain() {
    this.notice = null;
    this.force = true;
    this.savedText = "\u0000";
    this.emit();
    await this.save();
  }

  /** Writer renamed or moved the file. `to` is null when it went to the Trash. */
  moved(to: string | null) {
    if (to === null) {
      this.notice = { kind: "deleted" };
    } else {
      this.path = to;
    }
    this.emit();
  }

  dispose() {
    if (this.timer) clearTimeout(this.timer);
  }
}
