import { describe, expect, it } from "vitest";
import { composeSentences, diffSentences, plainOf } from "./sentence-diff";

describe("sentence diff", () => {
  const before = "The cat sat. It was **very** tired. Then it slept.";
  const after = "The cat sat. It was exhausted. Then it slept.";

  it("isolates the changed sentence", () => {
    const hunks = diffSentences(before, after);
    expect(hunks.map((h) => h.kind)).toEqual(["same", "change", "same"]);
    expect(hunks[1]).toEqual({ kind: "change", before: "It was **very** tired. ", after: "It was exhausted. " });
  });

  it("composes back to either version exactly", () => {
    const hunks = diffSentences(before, after);
    expect(composeSentences(hunks, [true])).toBe(after);
    expect(composeSentences(hunks, [false])).toBe(before);
  });

  it("lets each change be taken or kept on its own", () => {
    const a = "One. Two. Three. Four.";
    const b = "Uno. Two. Three. Quatre.";
    const hunks = diffSentences(a, b);
    expect(hunks.filter((h) => h.kind === "change")).toHaveLength(2);
    expect(composeSentences(hunks, [false, true])).toBe("One. Two. Three. Quatre.");
    expect(composeSentences(hunks, [true, false])).toBe("Uno. Two. Three. Four.");
  });

  it("pairs a run of rewritten sentences one to one", () => {
    const hunks = diffSentences("Keep. Alpha one. Beta two. End.", "Keep. Alpha 1. Beta 2. End.");
    expect(hunks.filter((h) => h.kind === "change").map((h) => h.kind === "change" && h.before)).toEqual(["Alpha one. ", "Beta two. "]);
    expect(composeSentences(hunks, [false, true])).toBe("Keep. Alpha one. Beta 2. End.");
  });

  it("keeps added and removed sentences as changes", () => {
    const hunks = diffSentences("Keep. Drop this. End.", "Keep. End. Added.");
    expect(composeSentences(hunks, [false, false])).toBe("Keep. Drop this. End.");
    expect(composeSentences(hunks, [true, true])).toBe("Keep. End. Added.");
  });
});

describe("plainOf", () => {
  it("reads Markdown as the editor's plain text", () => {
    expect(plainOf("- It was **very *really* tired**, see [the note](http://x.y) and `code`.")).toBe(
      "It was very really tired, see the note and code.",
    );
    expect(plainOf("snake_case_name stays")).toBe("snake_case_name stays");
  });
});
