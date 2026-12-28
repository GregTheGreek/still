import { describe, expect, it } from "vitest";
import { changedLines, findQuote, isStale, readComparison, readReview } from "./review";

// A Session 1 "Two Distinct Voices" draft, typos and tense shifts included.
const scene = [
  "Port Phasmatys is the major port town of Morytania. Ral was well on his way to the docks when the stranger fell into step beside him.",
  '"Not much to see. Foggy as always," Ral said.',
  '"The stories the fog tells. You don\'t see them?" Robin asked.',
  "Ral did not take his hand. A peculiar fellow he thought, but his loks even more deceiving.",
  "At the pier the boatman counted twice. The boatman said one fare.",
].join("\n\n");

describe("finding a quote", () => {
  it("finds the words when the model changed only quotation marks, spacing or a trailing ellipsis", () => {
    expect(findQuote("“The stories the fog tells. You don’t see them?”", scene)?.text).toBe("The stories the fog tells. You don't see them?");
    expect(findQuote("Port Phasmatys is the major port town…", scene)?.text).toBe("Port Phasmatys is the major port town");
    expect(findQuote("A peculiar  fellow he\nthought", scene)).toMatchObject({ text: "A peculiar fellow he thought", anchored: true, after: ", but his loks even more deceivi" });
  });

  it("refuses words that aren't there and doesn't anchor repeated or cross-paragraph quotes", () => {
    expect(findQuote("A peculiar fellow, he thought", scene)).toBeNull();
    expect(findQuote("his looks even more deceiving", scene)).toBeNull();
    expect(findQuote("x", scene)).toBeNull();
    expect(findQuote("The boatman", scene)?.anchored).toBe(true);
    expect(findQuote("the boatman", scene)?.anchored).toBe(true);
    expect(findQuote("boatman", scene)?.anchored).toBe(false);
    const across = findQuote("Foggy as always,\" Ral said. \"The stories", scene);
    expect(across?.text).toBe('Foggy as always," Ral said.\n\n"The stories');
    expect(across?.anchored).toBe(false);
  });
});

describe("reading a review", () => {
  const rich = {
    summary: "A good first attempt at **Two Distinct Voices**.",
    works: [
      {
        point: "The characters see the fog differently.",
        quotes: ['"Not much to see. Foggy as always." / "The stories the fog tells. You don\'t see them?"'],
        why: "Neither describes himself, yet we know both.",
      },
      { point: "The ending creates intrigue.", quotes: [], why: "The boatman's count makes us reread." },
      { point: "Invented praise.", quotes: ["Robin smiled at the water."], why: "Not in the draft." },
    ],
    improve: [
      {
        point: "Trust your dialogue more.",
        quotes: ["A peculiar fellow he thought, but his loks even more deceiving.", "He never blinked."],
        why: "We already know Ral finds Robin peculiar.",
        try: "Ask whether each line of narration reveals something new.",
      },
      { point: "Keep a consistent tense.", quotes: ["Port Phasmatys is the major port town…"], why: "Present slips into past.", try: "Narrate in past tense." },
    ],
    lookBack: { quote: "The stories the fog tells. You don't see them?", why: "Robin sees possibilities where Ral sees nothing." },
    next: "Focus on restraint.",
  };

  it("keeps every point and quote that is in the text, finds the stored words, and drops the rest", () => {
    const r = readReview("Here you go:\n```json\n" + JSON.stringify(rich) + "\n```", scene, "draft", "t");
    if (!r.ok) throw new Error(r.error);
    const v = r.value;
    expect(v.summary).toBe("A good first attempt at Two Distinct Voices.");
    expect(v.works.map((p) => [p.point, p.quotes.map((q) => q.text)])).toEqual([
      ["The characters see the fog differently.", ["Not much to see. Foggy as always", "The stories the fog tells. You don't see them?"]],
      ["The ending creates intrigue.", []],
    ]);
    // The fabricated second quote goes; its point stays on the real one.
    expect(v.improve[0].quotes.map((q) => q.text)).toEqual(["A peculiar fellow he thought, but his loks even more deceiving."]);
    expect(v.improve[0].try).toBe("Ask whether each line of narration reveals something new.");
    expect(v.improve[1].quotes[0].text).toBe("Port Phasmatys is the major port town");
    expect(v.lookBack?.quote.text).toBe("The stories the fog tells. You don't see them?");
    expect(v.next).toBe("Focus on restraint.");
    // The invented point and its quote, and the invented quote.
    expect(r.dropped).toBe(3);
  });

  it("drops a fabricated Look back answer, extra points and points with fields it doesn't know", () => {
    const many = Array.from({ length: 7 }, (_, i) => ({ point: `Point ${i}`, why: "Because." }));
    const r = readReview(
      JSON.stringify({
        summary: "Fine.",
        works: many,
        improve: [{ point: "Score it", why: "x", score: 8 }, { point: "No try in works", why: "x", try: "y" }],
        lookBack: { quote: "Ral laughed.", why: "Invented." },
      }),
      scene,
      "selection",
    );
    if (!r.ok) throw new Error(r.error);
    expect(r.value.works).toHaveLength(5);
    expect(r.value.improve.map((p) => p.point)).toEqual(["No try in works"]);
    expect(r.value.lookBack).toBeUndefined();
    expect(r.dropped).toBe(2 + 1 + 1);
    // Works points can't carry an experiment.
    expect(readReview(JSON.stringify({ works: [{ point: "a", why: "b", try: "c" }] }), scene, "draft").ok).toBe(false);
  });

  it("refuses scores, prose and answers whose every quote is invented", () => {
    expect(readReview(JSON.stringify({ ...rich, score: 7 }), scene, "draft")).toEqual({ ok: false, error: "The model's answer has an unknown field “score”." });
    expect(readReview("I can't help with that.", scene, "draft").ok).toBe(false);
    expect(readReview('{"works":"lots"}', scene, "draft").ok).toBe(false);
    expect(readReview(JSON.stringify({ works: [{ point: "a", quotes: ["not there"], why: "b" }] }), scene, "draft")).toEqual({
      ok: false,
      error: "The model's feedback didn't quote your text, so Still left it out.",
    });
    const missing = readReview('{"missing":"The excerpt stops before Robin answers."}', scene, "draft");
    expect(missing.ok && missing.value.missing).toBe("The excerpt stops before Robin answers.");
  });
});

describe("comparing a revision", () => {
  const before = "Ral did not take his hand. A peculiar fellow he thought. Robin smiled.";
  const after = "Ral did not take his hand. Robin let it hang there a moment. Robin smiled.";

  it("checks clearer and still-open quotes against the revision and lost quotes against the reviewed text", () => {
    const reply = JSON.stringify({
      summary: "The revision trusts the gesture.",
      clearer: [{ point: "The refusal shows Ral's suspicion.", quotes: ["Robin let it hang there a moment."], why: "We see it." }],
      lost: [
        { point: "Ral's voice in narration.", quotes: ["A peculiar fellow he thought."], why: "His wry tone is gone." },
        { point: "Invented loss.", quotes: ["Robin let it hang there a moment."], why: "That line is new, not lost." },
      ],
      unresolved: [{ point: "Robin's intent.", quotes: [], why: "Why offer a hand?" }],
      next: "Let gestures carry suspicion.",
    });
    const r = readComparison(reply, before, after, "draft", "t");
    if (!r.ok) throw new Error(r.error);
    expect(r.value.excerpt).toBe(after);
    expect(r.value.clearer[0].quotes[0]).toMatchObject({ text: "Robin let it hang there a moment.", anchored: true });
    expect(r.value.lost.map((p) => p.point)).toEqual(["Ral's voice in narration."]);
    expect(r.value.lost[0].quotes[0].anchored).toBe(false);
    expect(r.value.unresolved[0].point).toBe("Robin's intent.");
    expect(r.dropped).toBe(2);
    expect(readComparison('{"better":"the second"}', before, after, "draft").ok).toBe(false);
    expect(readComparison("{}", before, after, "draft").ok).toBe(false);
  });

  it("finds the changed lines itself, and sees when the reviewed text was edited", () => {
    expect(changedLines(before, after)).toEqual([{ before: "A peculiar fellow he thought.", after: "Robin let it hang there a moment." }]);
    const review = { scope: "selection" as const, excerpt: "A peculiar fellow he thought.", summary: "s", works: [], improve: [], created: "t" };
    expect(isStale(review, `Intro.\n\n${before}`)).toBe(false);
    expect(isStale(review, `Intro.\n\n${after}`)).toBe(true);
  });
});
