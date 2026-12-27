import { describe, expect, it } from "vitest";
import crossingBook from "./crossing-book.md?raw";
import coursePrompt from "../../docs/practice/prompt.md?raw";
import courseTemplate from "../../docs/practice/template.md?raw";
import { FORMAT_EXAMPLE, MAX_IMPORT_BYTES, parseAdaptReply, parsePlanMarkdown, planToMarkdown, validatePlan, type Plan } from "./plan";

const plan = (md: string): Plan => {
  const r = parsePlanMarkdown(md);
  if (!r.ok) throw new Error(r.errors.join("\n"));
  return r.plan;
};

describe("finished plans in Markdown", () => {
  it("reads the bundled course as seven sessions that revisit earlier ones", () => {
    const p = plan(crossingBook);
    expect(p.title).toBe("The Crossing Book");
    expect(p.sessions.map((s) => s.revisit ?? 0)).toEqual([0, 1, 1, 0, 0, 2, 1]);
    // The introduction before the first exercise is skipped.
    expect(p.sessions[0].exercise).toMatch(/^Two people meet at a crossing\./);
    expect(p.sessions[0].reflection).toBe("Which line shows what the other person can no longer do after that action?");
    expect(p.sessions[1].exercise).not.toMatch(/Revisit/);
  });

  it("reads the template and the prompt's example the panel hands out", () => {
    const t = plan(courseTemplate);
    expect(t.title).toBe("One Room");
    expect(t.sessions.map((s) => [s.title, s.revisit ?? 0])).toEqual([["The room", 0], ["The visitor", 1], ["After", 0]]);
    // The rules in the introduction are skipped, not read as an exercise.
    expect(t.sessions[0].exercise).toMatch(/^Put one person alone/);
    const example = /```markdown\n([\s\S]*?)\n```/.exec(coursePrompt)?.[1] ?? "";
    expect(plan(example).sessions.map((s) => s.revisit ?? 0)).toEqual([0, 1]);
  });

  it("reads the format example it shows when parsing fails", () => {
    expect(plan(FORMAT_EXAMPLE).sessions[1]).toEqual({
      title: "The other side",
      exercise: "Retell the encounter through the other person's eyes. Keep one gesture identical and change its meaning.",
      focus: "Point of view: the same gesture means something else from the other side of the desk.",
      reflection: "What does the repeated gesture mean now?",
      revisit: 1,
    });
  });

  it("exports a plan that reads back unchanged, with multi-paragraph exercises and CRLF input", () => {
    const md = "# T\r\n\r\n## A\r\n\r\nOne.\r\nStill one.\r\n\r\n- a\r\n- b\r\n\r\n**Look back:** Why?\r\n\r\n## B\r\nRevisit 1\r\n\r\nTwo.\r\n\r\n**Look back.** How?\r\n";
    const p = plan(md);
    expect(p.sessions[0]).toEqual({ title: "A", exercise: "One.\nStill one.\n\n- a\n- b", reflection: "Why?" });
    expect(p.sessions[1].reflection).toBe("How?");
    expect(plan(planToMarkdown(p))).toEqual(p);
    const book = plan(crossingBook);
    expect(plan(planToMarkdown(book))).toEqual(book);
  });

  it("reads an optional Focus paragraph wherever it sits, and exports it so it reads back", () => {
    const p = plan("# T\n\n## A\n\n**Focus:** A decision made visible.\n\nWrite it.\n\nThen stop.\n\n**Look back** Q?\n\n## B\nRevisit 1\n\nAgain.\n\n**Look back** R?\n");
    expect(p.sessions[0]).toEqual({ title: "A", exercise: "Write it.\n\nThen stop.", focus: "A decision made visible.", reflection: "Q?" });
    // Without a Focus, there's none: the question stands in for it.
    expect(p.sessions[1].focus).toBeUndefined();
    expect(planToMarkdown(p)).toContain("Then stop.\n\n**Focus** A decision made visible.\n\n**Look back** Q?");
    expect(plan(planToMarkdown(p))).toEqual(p);
    // Every bundled session has a focus, and the template's first two do.
    expect(plan(crossingBook).sessions.every((s) => s.focus)).toBe(true);
    expect(plan(courseTemplate).sessions.map((s) => !!s.focus)).toEqual([true, true, false]);
    // Two focuses are refused, and so is a Focus paragraph hidden in an exercise.
    expect(parsePlanMarkdown("# T\n\n## A\n\n**Focus** One.\n\n**Focus** Two.\n\nW.\n\n**Look back** Q?\n").ok).toBe(false);
    expect(validatePlan({ title: "T", sessions: [{ title: "A", exercise: "W.\n\n**Focus** sneaky", reflection: "Q?" }] }).ok).toBe(false);
    expect(validatePlan({ title: "T", sessions: [{ title: "A", exercise: "W.", focus: 3, reflection: "Q?" }] }).ok).toBe(false);
  });

  it("treats headings inside code fences as exercise text", () => {
    const p = plan("# T\n\n## A\n\n```\n## not a session\n```\n\n**Look back** Q?\n");
    expect(p.sessions).toHaveLength(1);
    expect(p.sessions[0].exercise).toContain("## not a session");
  });

  it("names what is wrong: a missing Look back, a second title, a forward reference", () => {
    const r = parsePlanMarkdown("# T\n\n## A\nRevisit 2\n\nDo it.\n\n## B\n\nDo more.\n\n**Look back** Q?\n\n# U\n");
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.join("\n")).toMatch(/Exercise 1, “A”, should end with a paragraph beginning \*\*Look back\*\*/);
    expect(r.errors.join("\n")).toMatch(/comes after the first exercise/);
    const fwd = parsePlanMarkdown("# T\n\n## A\nRevisit 1\n\nDo it.\n\n**Look back** Q?\n");
    expect(fwd.ok).toBe(false);
    if (!fwd.ok) expect(fwd.errors[0]).toMatch(/Session 1 revisits 1/);
  });

  it("refuses files over 64 KiB, counting bytes rather than characters", () => {
    // 22,000 three-byte characters are under 64 Ki characters but over 64 KiB.
    const big = `# T\n\n## A\n\n${"€".repeat(22_000)}\n\n**Look back** Q?\n`;
    expect(big.length).toBeLessThan(MAX_IMPORT_BYTES);
    expect(parsePlanMarkdown(big).ok).toBe(false);
  });
});

describe("plans from the model", () => {
  const session = { title: "A", exercise: "Write.", reflection: "Why?" };

  it("accepts a fenced JSON answer and keeps its warnings as text", () => {
    const r = parseAdaptReply('Here:\n```json\n{"warnings":["Step 3 contradicts step 1."],"plan":{"title":"T","sessions":[{"title":"A","exercise":"Write.","reflection":"Why?","revisit":null}]}}\n```');
    expect(r).toEqual({ ok: true, plan: { title: "T", sessions: [session] }, warnings: ["Step 3 contradicts step 1."] });
  });

  it("rejects unknown fields, empty fields, bad references and too many sessions", () => {
    const bad = (v: unknown) => validatePlan(v).ok;
    expect(bad({ title: "T", sessions: [{ ...session, tools: ["x"] }] })).toBe(false);
    expect(bad({ title: "T", sessions: [session], author: "x" })).toBe(false);
    expect(bad({ title: "T", sessions: [{ ...session, reflection: "  " }] })).toBe(false);
    expect(bad({ title: "T", sessions: [session, { ...session, revisit: 2 }] })).toBe(false);
    expect(bad({ title: "T", sessions: [session, { ...session, revisit: 1.5 }] })).toBe(false);
    expect(bad({ title: "T", sessions: [] })).toBe(false);
    expect(bad({ title: "T", sessions: Array(31).fill(session) })).toBe(false);
    expect(bad({ title: "T", sessions: Array(30).fill(session) })).toBe(true);
    expect(bad({ title: "T", sessions: [session, { ...session, revisit: 1 }] })).toBe(true);
    expect(parseAdaptReply('{"plan":{"title":"T","sessions":[]},"run":"rm -rf"}').ok).toBe(false);
  });

  it("rejects text that would not survive export as a finished plan", () => {
    expect(validatePlan({ title: "T", sessions: [{ ...session, exercise: "One\n## Two" }] }).ok).toBe(false);
    expect(validatePlan({ title: "T", sessions: [{ ...session, reflection: "One?\n\nTwo?" }] }).ok).toBe(false);
  });
});
