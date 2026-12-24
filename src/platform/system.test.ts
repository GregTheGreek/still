import { describe, expect, it } from "vitest";
import { keys } from "./system";

describe("keys", () => {
  it("names Mac shortcuts the Linux way, Ctrl before Alt before Shift", () => {
    expect(keys("Strikethrough ⇧⌘X", false)).toBe("Strikethrough Ctrl+Shift+X");
    expect(keys("Replace (⌥⌘F)", false)).toBe("Replace (Ctrl+Alt+F)");
    expect(keys("Accept (⌘↩)", false)).toBe("Accept (Ctrl+Enter)");
    expect(keys("⌘1–3", false)).toBe("Ctrl+1–3");
    expect(keys("⌘+ and ⌘− change it", false)).toBe("Ctrl++ and Ctrl+− change it");
  });

  it("leaves the Mac's own names alone", () => {
    expect(keys("Strikethrough ⇧⌘X", true)).toBe("Strikethrough ⇧⌘X");
  });
});
