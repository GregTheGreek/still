/** A stand-in for `writer-ai` that answers with canned feedback, proposals
 *  and research on timers. Development only: it makes no network calls and
 *  is loaded only when asked for (backend.ts). */

import type {
  AiCommands,
  AiEvent,
  DecisionEntry,
  Dossier,
  Feedback,
  MemoryInfo,
  ProposalRequest,
  ProviderInfo,
  ReviewRequest,
} from "../platform/commands";
import type { AiBackend } from "./backend";

const later = (ms: number, fn: () => void) => setTimeout(fn, ms);
let ids = 0;
const nextId = (prefix: string) => `${prefix}_${Date.now().toString(36)}${(ids++).toString(36)}`;

/** Words that make the `claims` reviewer look twice. */
const CLAIM = /\b((?:\d[\d,.]*|two|three|four|five|ten)\s*(?:%|percent|times(?: more| less)?(?: likely)?)|studies show|always|everyone|most people)\b/i;
const ARGUMENT = /\b(should|must|therefore|clearly)\b/i;

/** "very good" → "good": the fake on-demand model only tightens. */
const tighten = (md: string) => md.replace(/\b(very|really|basically|actually|just) /gi, "").replace(/\s+,/g, ",");

export function fakeBackend(): AiBackend {
  const listeners = new Set<(e: AiEvent) => void>();
  const emit = (e: AiEvent) => listeners.forEach((cb) => cb(e));
  const saved = new Map<string, Feedback[]>();
  const log: DecisionEntry[] = [];
  const dossiers = new Map<string, Dossier>();
  let running = 0;
  const status = (delta: number) => {
    running += delta;
    emit({ type: "status", running, queued: 0, paused: null, runsThisHour: 0, maxRunsPerHour: 30, tokensToday: 0, dailyTokenBudget: 300_000 });
  };
  let providers: ProviderInfo[] = [];
  let memories: MemoryInfo[] = [
    { id: "m1", kind: "preference", scope: "personal", source: "written", updated: "2026-12-20", preview: "Prefers British spelling." },
    { id: "m2", kind: "requirement", scope: "personal", source: "decision", updated: "2026-12-21", preview: "Never use semicolons." },
    { id: "m3", kind: "project", scope: "project:Essays", source: "written", updated: "2026-12-18", preview: "The essays are for a general audience." },
  ];

  const card = (req: ReviewRequest, reviewer: Feedback["reviewer"], kind: string, quote: string, comment: string): Feedback => {
    const at = req.text.indexOf(quote);
    return {
      id: nextId("f"),
      reviewer,
      kind,
      quote,
      before: req.text.slice(Math.max(0, at - 32), at),
      after: req.text.slice(at + quote.length, at + quote.length + 32),
      comment,
      sources:
        reviewer === "claims"
          ? [
              {
                url: "https://example.org/survey-2024",
                title: "National Health Survey 2024",
                excerpt: "Respondents who smoked daily reported a persistent cough about twice as often.",
                stance: "contradicts",
              },
            ]
          : [],
      confidence: 0.8,
      status: "open",
      created: new Date().toISOString(),
    };
  };

  function review(req: ReviewRequest) {
    status(1);
    later(1200, () => {
      status(-1);
      const items: Feedback[] = [];
      const claim = CLAIM.exec(req.text);
      if (claim)
        items.push(card(req, "claims", "statistic", claim[0], "This figure reads as precise; a reader will want to know where it comes from."));
      const words = req.text.split(/\s+/).length;
      const argued = ARGUMENT.exec(req.text);
      if (req.trigger !== "sentence" && words >= 30 && argued)
        items.push(card(req, "counterpoints", "counterargument", argued[0], "A sceptic would say the cost falls on people this paragraph doesn't mention. Worth one sentence?"));
      if (items.length === 0) return;
      saved.set(req.doc, [...(saved.get(req.doc) ?? []), ...items]);
      emit({ type: "feedback", doc: req.doc, blockId: req.blockId, items });
    });
  }

  function propose(req: ProposalRequest) {
    status(1);
    later(900, () => {
      status(-1);
      const edits = req.blocks
        .map((b) => ({ blockId: b.id, before: b.markdown, after: tighten(b.markdown) }))
        .filter((e) => e.after !== e.before);
      if (edits.length === 0) {
        emit({ type: "proposal_failed", doc: req.doc, requestId: req.requestId, message: "No changes to suggest for this passage." });
        return;
      }
      emit({ type: "proposal", doc: req.doc, requestId: req.requestId, proposal: { id: nextId("p"), edits, note: "Cut intensifiers that add no meaning." } });
    });
  }

  function research(question: string): string {
    const id = nextId("r");
    const d: Dossier = {
      id,
      question,
      created: new Date().toISOString(),
      phase: "planning",
      questions: [],
      notes: [],
      sources: [],
      budget: { searches: [0, 20], scholarly: [0, 25], pages: [0, 30] },
    };
    const send = () => {
      dossiers.set(id, structuredClone(d));
      emit({ type: "research", dossier: structuredClone(d) });
    };
    send();
    later(700, () => {
      d.phase = "researching";
      d.questions = [
        { id: "q1", text: "How large is the measured effect in cohort studies?", state: "running" },
        { id: "q2", text: "Which confounders do critics point to?", state: "running" },
        { id: "q3", text: "Has the finding been replicated since 2015?", state: "queued" },
      ];
      send();
    });
    later(1600, () => {
      d.sources.push(
        { n: 1, url: "https://example.org/cohort", title: "A 20-year cohort of 12,000 adults", site: "example.org" },
        { n: 2, url: "https://example.net/review", title: "Confounding in respiratory studies: a review", site: "example.net" },
      );
      d.notes.push({
        id: "n1",
        questionId: "q1",
        claim: "Daily smokers reported chronic cough about 2.1 times as often as non-smokers.",
        evidence: "Self-reported symptoms, adjusted for age and sex.",
        quote: "an adjusted odds ratio of 2.1",
        excerpt: "…daily smoking was associated with chronic cough (an adjusted odds ratio of 2.1)…",
        grounding: "read",
        sources: [1],
      });
      d.questions[0].state = "done";
      d.questions[2].state = "running";
      d.budget = { searches: [4, 20], scholarly: [6, 25], pages: [5, 30] };
      send();
    });
    later(2600, () => {
      d.notes.push({
        id: "n2",
        questionId: "q2",
        claim: "Occupational dust exposure explains part of the gap in older cohorts.",
        evidence: "The review finds weaker effects after adjusting for occupation.",
        quote: null,
        excerpt: "Adjusting for occupational exposure reduced the association by roughly a third.",
        grounding: "snippet",
        sources: [2],
      });
      for (const q of d.questions) if (d.phase !== "cancelled") q.state = "done";
      d.phase = d.phase === "cancelled" ? d.phase : "done";
      d.budget = { searches: [9, 20], scholarly: [11, 25], pages: [12, 30] };
      send();
    });
    return id;
  }

  const commands: AiCommands = {
    submit: async (r) => review(r),
    cancel: async () => {},
    feedback: async (doc) => (saved.get(doc) ?? []).filter((f) => f.status === "open"),
    decide: async (doc, id, decision) => {
      const items = saved.get(doc) ?? [];
      const f = items.find((x) => x.id === id);
      if (!f) return;
      f.status = decision === "helpful" ? "helpful" : "dismissed";
      log.push({ reviewer: f.reviewer, kind: f.kind, decision, doc, at: Date.now() });
    },
    propose: async (r) => propose(r),
    record: async (doc, entries) => {
      for (const e of entries) log.push({ ...e, doc, at: Date.now() });
    },
    decisions: async () => [...log],
    thresholds: async () => [
      { reviewer: "claims", kind: "statistic", base: 0.7, current: 0.8 },
      { reviewer: "reasoning", kind: "false_dichotomy", base: 0.7, current: 0.7 },
    ],
    resetThreshold: async () => {},
    providers: async () => providers,
    addProvider: async (p) => {
      const info: ProviderInfo = {
        id: `${p.kind}-${providers.length + 1}`,
        kind: p.kind,
        label: p.label,
        baseUrl: p.baseUrl,
        signedIn: !!p.apiKey,
        models: p.kind === "anthropic" ? ["claude-haiku-5-5", "claude-sonnet-5-6", "claude-opus-5-5"] : ["gpt-5.6-mini", "gpt-5.6"],
      };
      providers = [...providers, info];
      return info;
    },
    removeProvider: async (id) => {
      providers = providers.filter((p) => p.id !== id);
    },
    testProvider: async () => ({ ok: true, message: "Connected. The model answered in 0.8 seconds." }),
    signInStart: async () => ({ method: "device_code", verificationUrl: "https://example.com/device", userCode: "WXYZ-1234" }),
    signInFinish: async (kind) => commands.addProvider({ kind, label: "Subscription", baseUrl: null, apiKey: "token" }),
    signInCancel: async () => {},
    setSearchKey: async () => {},
    memoryList: async () => memories,
    memoryOpen: async () => {},
    memoryDelete: async (id) => {
      memories = memories.filter((m) => m.id !== id);
    },
    memoryAdd: async (m) => {
      const info: MemoryInfo = { id: nextId("m"), kind: m.kind, scope: m.scope, source: m.source, updated: new Date().toISOString().slice(0, 10), preview: m.text };
      memories = [...memories, info];
      return info;
    },
    researchStart: async (_doc, q) => research(q),
    researchCancel: async (id) => {
      const d = dossiers.get(id);
      if (d && d.phase !== "done") {
        d.phase = "cancelled";
        emit({ type: "research", dossier: d });
      }
    },
    researchList: async () => [...dossiers.values()],
    researchGet: async (id) => dossiers.get(id)!,
    researchSave: async (id, folder) => `${folder}/${dossiers.get(id)?.question.slice(0, 40) ?? "Research"}.md`,
  };

  return {
    commands,
    onEvent: async (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
}
