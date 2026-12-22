import { describe, expect, it } from "vitest";
import type { CommandError, DocumentFile } from "../platform/commands";
import { DocumentSession, type Backend } from "./document";

/** An in-memory library that behaves like the Rust commands. */
function fakeDisk() {
  const disk = new Map<string, { text: string; mtime: number }>();
  let clock = 1;
  const err = (kind: CommandError["kind"]): CommandError => ({ kind, message: kind });
  const backend: Backend = {
    async open(path) {
      const f = disk.get(path);
      if (!f) throw err("NotFound");
      return { path, text: f.text, mtime: f.mtime, readOnly: false } satisfies DocumentFile;
    },
    async save(path, text, expected) {
      const f = disk.get(path);
      if (expected !== null && !f) throw err("NotFound");
      if (expected !== null && f!.mtime !== expected) throw err("Conflict");
      disk.set(path, { text, mtime: ++clock });
      return { mtime: clock };
    },
    async create(folder, firstLine) {
      let path = `${folder}/${firstLine.replace(/^#+\s*/, "")}.md`;
      if (disk.has(path)) path = path.replace(/\.md$/, "-2.md");
      disk.set(path, { text: "", mtime: ++clock });
      return path;
    },
    async retitle(path, firstLine) {
      const to = `${path.slice(0, path.lastIndexOf("/"))}/${firstLine.replace(/^#+\s*/, "")}.md`;
      if (to === path) return path;
      disk.set(to, disk.get(path)!);
      disk.delete(path);
      return to;
    },
  };
  /** Another app writes the file. */
  const external = (path: string, text: string) => disk.set(path, { text, mtime: ++clock });
  return { disk, backend, external };
}

describe("DocumentSession", () => {
  it("writes nothing for an untitled window until there is text, then names the file from its first line", async () => {
    const { disk, backend } = fakeDisk();
    const s = new DocumentSession(backend, { path: null, autoName: false, folder: "/lib" }, () => {});
    s.edit("   \n");
    await s.save();
    expect(disk.size).toBe(0);
    s.edit("# Essay\n\nBody");
    await s.save();
    expect(s.path).toBe("/lib/Essay.md");
    expect(disk.get("/lib/Essay.md")?.text).toBe("# Essay\n\nBody");
    // Still named automatically: changing the first line renames the file.
    s.edit("# Final essay\n\nBody");
    await s.save();
    expect([...disk.keys()]).toEqual(["/lib/Final essay.md"]);
  });

  it("stops following the first line after a rename the writer chose", async () => {
    const { disk, backend } = fakeDisk();
    const s = new DocumentSession(backend, { path: null, autoName: true, folder: "/lib" }, () => {});
    s.edit("Draft");
    await s.save();
    disk.set("/lib/Chosen.md", disk.get("/lib/Draft.md")!);
    disk.delete("/lib/Draft.md");
    s.moved("/lib/Chosen.md", true);
    s.edit("Draft, longer");
    await s.save();
    expect([...disk.keys()]).toEqual(["/lib/Chosen.md"]);
    expect(disk.get("/lib/Chosen.md")?.text).toBe("Draft, longer");
  });

  it("never overwrites another app's change; Keep mine and Use the file on disk resolve it", async () => {
    const { disk, backend, external } = fakeDisk();
    external("/lib/a.md", "original");
    const s = new DocumentSession(backend, { path: "/lib/a.md", autoName: false, folder: "/lib" }, () => {});
    await s.load();
    s.edit("mine");
    external("/lib/a.md", "theirs");
    await s.save();
    expect(s.notice).toEqual({ kind: "conflict" });
    expect(disk.get("/lib/a.md")?.text).toBe("theirs");
    // While the bar is up, autosave doesn't write either.
    await s.save();
    expect(disk.get("/lib/a.md")?.text).toBe("theirs");
    await s.keepMine();
    expect(s.notice).toBeNull();
    expect(disk.get("/lib/a.md")?.text).toBe("mine");

    s.edit("mine again");
    external("/lib/a.md", "theirs again");
    expect(await s.changedOnDisk()).toBeNull();
    expect(s.notice).toEqual({ kind: "conflict" });
    // Quitting now keeps this window's text; the next launch shows it with the bar.
    expect(s.unsavedText()).toBe("mine again");
    const next = new DocumentSession(backend, { path: "/lib/a.md", autoName: false, folder: "/lib" }, () => {});
    await next.load();
    next.restoreUnsaved("mine again");
    expect(next.notice).toEqual({ kind: "conflict" });
    expect(next.current()).toBe("mine again");
    await next.save();
    expect(disk.get("/lib/a.md")?.text).toBe("theirs again");

    expect(await s.useDisk()).toBe("theirs again");
    expect(s.dirty).toBe(false);
    expect(s.unsavedText()).toBeNull();
  });

  it("reloads a clean window when the file changes, and ignores its own saves", async () => {
    const { backend, external } = fakeDisk();
    external("/lib/a.md", "one");
    const s = new DocumentSession(backend, { path: "/lib/a.md", autoName: false, folder: "/lib" }, () => {});
    await s.load();
    s.edit("two");
    await s.save();
    expect(await s.changedOnDisk()).toBeNull();
    external("/lib/a.md", "three");
    expect(await s.changedOnDisk()).toBe("three");
  });

  it("keeps the text of a deleted file and can save it again", async () => {
    const { disk, backend, external } = fakeDisk();
    external("/lib/a.md", "one");
    const s = new DocumentSession(backend, { path: "/lib/a.md", autoName: false, folder: "/lib" }, () => {});
    await s.load();
    s.edit("two");
    disk.delete("/lib/a.md");
    await s.save();
    expect(s.notice).toEqual({ kind: "deleted" });
    expect(disk.has("/lib/a.md")).toBe(false);
    await s.saveAgain();
    expect(disk.get("/lib/a.md")?.text).toBe("two");
  });
});
