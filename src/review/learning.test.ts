import { describe, expect, it } from "vitest";
import type { DecisionEntry } from "../platform/commands";
import { describeSuggestion, editDecisions, LEARNING_COOLDOWN_MS, suggestion } from "./learning";

const DAY = 24 * 60 * 60 * 1000;
let clock = 1_000_000;
const e = (decision: DecisionEntry["decision"], doc = "a", kind = "statistic", reviewer = "claims"): DecisionEntry => ({
  reviewer,
  kind,
  decision,
  doc,
  at: (clock += 1000),
});

describe("suggestion", () => {
  it("asks after three dismissals in a row across two documents", () => {
    const log = [e("dismiss", "a"), e("dismiss", "a"), e("dismiss", "b")];
    expect(suggestion(log, clock + 1)).toEqual({ reviewer: "claims", kind: "statistic" });
  });

  it("needs two documents and an unbroken run", () => {
    expect(suggestion([e("dismiss"), e("dismiss"), e("dismiss")], clock + 1)).toBeNull();
    const broken = [e("dismiss", "a"), e("dismiss", "b"), e("helpful", "a"), e("dismiss", "b")];
    expect(suggestion(broken, clock + 1)).toBeNull();
    // A helpful card on another kind does not break this kind's run.
    const other = [e("dismiss", "a"), e("helpful", "a", "quotation"), e("dismiss", "b"), e("dismiss", "b")];
    expect(suggestion(other, clock + 1)).toEqual({ reviewer: "claims", kind: "statistic" });
  });

  it("counts again after Not now, and waits a day after any answer", () => {
    const later = [e("dismiss", "a"), e("dismiss", "b"), e("dismiss", "b"), e("later")];
    expect(suggestion(later, clock + 1)).toBeNull();
    const asked = clock;
    const again = [...later, e("dismiss", "a"), e("dismiss", "b"), e("dismiss", "b")];
    expect(suggestion(again, asked + LEARNING_COOLDOWN_MS - 10_000)).toBeNull();
    expect(suggestion(again, asked + DAY + 1)).toEqual({ reviewer: "claims", kind: "statistic" });
  });

  it("never asks again about a kind remembered or switched off", () => {
    const log = [e("dismiss", "a"), e("dismiss", "b"), e("dismiss", "b"), e("remembered")];
    const more = [...log, e("dismiss", "a"), e("dismiss", "b"), e("dismiss", "a")];
    expect(suggestion(more, clock + 2 * DAY)).toBeNull();
  });
});

describe("edit decisions", () => {
  it("files each changed sentence's kinds as accept or reject", () => {
    const entries = editDecisions([
      { before: "We bought apples, pears and plums.", after: "We bought apples, pears, and plums.", taken: false },
      { before: "It's late.", after: "It is late.", taken: true },
    ]);
    expect(entries).toEqual([
      { reviewer: "edit", kind: "oxford\tadd", decision: "reject" },
      { reviewer: "edit", kind: "contractions\texpand", decision: "accept" },
    ]);
    expect(describeSuggestion({ reviewer: "edit", kind: "oxford\tadd" }).rule).toBe(
      "Don't use the serial (Oxford) comma.",
    );
  });
});
