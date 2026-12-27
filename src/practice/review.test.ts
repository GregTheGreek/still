import { describe, expect, it } from "vitest";
import { changedLines, isStale, readComparison, readReview } from "./review";

// The spec's example: the clerk who buried the boy yesterday.
const scene = "The woman pushed a month's wages across the desk. He swept the coins into his sleeve. He dipped his pen.";

describe("reading a review", () => {
  it("keeps one Keep and one Try note that quote the text, Keep first", () => {
    const reply = JSON.stringify({
      notes: [
        { kind: "try", quote: "He dipped his pen.", effect: "Leaves me wondering whether he'll sign.", experiment: "Show where the ink lands." },
        { kind: "keep", quote: "swept the coins into his sleeve", effect: "Makes the payment feel illicit." },
      ],
    });
    const r = readReview("Sure:\n```json\n" + reply + "\n```", scene, "draft", "t");
    expect(r.ok && r.value).toEqual({
      scope: "draft",
      excerpt: scene,
      created: "t",
      notes: [
        { kind: "keep", quote: "swept the coins into his sleeve", effect: "Makes the payment feel illicit.", before: "nth's wages across the desk. He ", after: ". He dipped his pen.", anchored: true },
        {
          kind: "try",
          quote: "He dipped his pen.",
          effect: "Leaves me wondering whether he'll sign.",
          experiment: "Show where the ink lands.",
          before: "s wages across the desk. He swept the coins into his sleeve. ".slice(-32),
          after: "",
          anchored: true,
        },
      ],
    });
  });

  it("drops fabricated quotes, extra notes, unknown kinds and fields, and leaves ambiguous quotes unanchored", () => {
    const reply = JSON.stringify({
      notes: [
        { kind: "keep", quote: "He wrote the boy's name", effect: "Invented." },
        { kind: "keep", quote: "He", effect: "Occurs three times." },
        { kind: "keep", quote: "his sleeve", effect: "A second Keep." },
        { kind: "score", quote: "his pen", effect: "8/10" },
        { kind: "try", quote: "his pen", effect: "Fine.", run: "rm -rf" },
        { kind: "try", quote: "dipped", effect: "Undecided.", experiment: "Let the ink land." },
      ],
    });
    const r = readReview(reply, scene, "selection");
    if (!r.ok) throw new Error(r.error);
    expect(r.value.notes.map((n) => [n.kind, n.quote, n.anchored])).toEqual([
      ["keep", "He", false],
      ["try", "dipped", true],
    ]);
    expect(r.dropped).toBe(4);
    // A Keep note can't carry an experiment.
    const keepWithExperiment = readReview(JSON.stringify({ notes: [{ kind: "keep", quote: "his pen", effect: "x", experiment: "y" }] }), scene, "draft");
    expect(keepWithExperiment.ok).toBe(false);
  });

  it("accepts a Keep note alone, or only what's missing, and refuses everything else", () => {
    expect(readReview('{"notes":[{"kind":"keep","quote":"his pen","effect":"Already clear."}]}', scene, "draft").ok).toBe(true);
    const missing = readReview('{"notes":[],"missing":"The excerpt stops before he decides."}', scene, "draft");
    expect(missing.ok && missing.value.missing).toBe("The excerpt stops before he decides.");
    expect(readReview('{"notes":[],"score":3}', scene, "draft").ok).toBe(false);
    expect(readReview("I can't help with that.", scene, "draft").ok).toBe(false);
    expect(readReview('{"notes":[{"kind":"keep","quote":"not there","effect":"x"}]}', scene, "draft")).toEqual({
      ok: false,
      error: "The model's notes didn't quote your text, so Still left them out.",
    });
  });
});

describe("comparing a revision", () => {
  const revised = "The woman pushed a month's wages across the desk. He swept the coins into his sleeve. He wrote the boy's name under Arrivals.";

  it("reads what became clearer, was lost or is unresolved, and nothing else", () => {
    const r = readComparison('{"clearer":"Putting the name under Arrivals creates a false record.","unresolved":"Who will notice?"}', revised, "draft", "t");
    expect(r.ok && r.value).toEqual({
      scope: "draft",
      excerpt: revised,
      clearer: "Putting the name under Arrivals creates a false record.",
      unresolved: "Who will notice?",
      created: "t",
    });
    expect(readComparison('{"better":"the second"}', revised, "draft").ok).toBe(false);
    expect(readComparison("{}", revised, "draft").ok).toBe(false);
  });

  it("finds the changed lines itself, and sees when the reviewed text was edited", () => {
    expect(changedLines(scene, revised)).toEqual([{ before: "He dipped his pen.", after: "He wrote the boy's name under Arrivals." }]);
    const review = { scope: "selection" as const, excerpt: "He dipped his pen.", notes: [], created: "t" };
    expect(isStale(review, `Intro.\n\n${scene}`)).toBe(false);
    expect(isStale(review, `Intro.\n\n${revised}`)).toBe(true);
  });
});
