/** Settings › AI (ARCHITECTURE.md, sections 6, 11 and 13): providers,
 *  models, reviewers, limits, research and memory. It lives outside
 *  src/review so it works while AI is off, which is how AI gets turned on. */

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  ai as aiCommands,
  errorMessage,
  REVIEWER_NAMES,
  type AiCommands,
  type AiSettings,
  type MemoryInfo,
  type ProviderInfo,
  type ProviderKind,
  type ReviewerId,
  type SignInStart,
  type Threshold,
} from "../../platform/commands";

type Patch = { [K in keyof AiSettings]?: AiSettings[K] extends object ? Partial<AiSettings[K]> : AiSettings[K] };

interface Props {
  ai: AiSettings;
  /** Saves a change to the `ai` section; nested objects are merged. */
  onChange: (patch: Patch) => void;
  commands?: AiCommands;
}

const REVIEWER_HELP: Record<ReviewerId, string> = {
  claims: "Flags claims a careful reader would want supported: figures, “studies show”, sweeping generalizations.",
  sources: "Finds up to three supporting and two contradicting sources for a Needs evidence card. Needs research.",
  citations: "Checks your links, footnotes and quotations, and flags the ones that don't hold up.",
  counterpoints: "Offers the strongest counterargument to an argumentative paragraph, at most one.",
  reasoning: "Points out gaps in logic: leaps, circular reasoning, false dichotomies, correlation taken as cause.",
};

const KINDS: { kind: ProviderKind; label: string; needs: "key" | "url" | "url+key" }[] = [
  { kind: "anthropic", label: "Anthropic (recommended)", needs: "key" },
  { kind: "openai", label: "OpenAI", needs: "key" },
  { kind: "openai_compatible", label: "OpenAI-compatible server (Ollama, LM Studio, OpenRouter)", needs: "url+key" },
  { kind: "chat_completions", label: "Local server, Chat Completions only", needs: "url" },
];

const SEARCH: { id: AiSettings["research"]["webSearch"]; label: string }[] = [
  { id: "none", label: "None (scholarly search only)" },
  { id: "brave", label: "Brave Search" },
  { id: "tavily", label: "Tavily" },
  { id: "exa", label: "Exa" },
  { id: "searxng", label: "SearXNG server" },
];

const input =
  "rounded-md border border-[color-mix(in_srgb,var(--color-ink)_15%,transparent)] bg-transparent px-2 py-1 text-[13px] text-ink outline-none focus:border-ink-faint disabled:opacity-50";
const button =
  "rounded-md border border-[color-mix(in_srgb,var(--color-ink)_15%,transparent)] px-2.5 py-1 text-[12px] text-ink hover:border-ink-faint disabled:opacity-40";
const link = "text-[12px] text-ink-faint underline-offset-2 hover:text-ink hover:underline";

function Section({ title, children, note }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="border-t border-[color-mix(in_srgb,var(--color-ink)_10%,transparent)] py-4 first:border-t-0 first:pt-0">
      <h2 className="text-[13px] font-semibold">{title}</h2>
      {note && <p className="mt-0.5 text-[12px] text-ink-faint">{note}</p>}
      <div className="mt-3 space-y-3">{children}</div>
    </section>
  );
}

function Toggle({ label, help, checked, disabled, onChange }: { label: string; help?: string; checked: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className={`flex items-start gap-2.5 ${disabled ? "opacity-50" : ""}`}>
      <input type="checkbox" className="mt-0.5 accent-[var(--color-ink)]" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <span className="block text-[13px]">{label}</span>
        {help && <span className="block text-[12px] text-ink-faint">{help}</span>}
      </span>
    </label>
  );
}

function NumberField({ label, value, min, step, onChange }: { label: string; value: number; min: number; step?: number; onChange: (n: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  return (
    <label className="flex items-center justify-between gap-4 text-[13px]">
      <span>{label}</span>
      <input
        type="number"
        min={min}
        step={step ?? 1}
        className={`${input} w-28 text-right`}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          const n = Math.max(min, Math.round(Number(text)));
          if (Number.isFinite(n) && n !== value) onChange(n);
          else setText(String(value));
        }}
      />
    </label>
  );
}

function AddProvider({ commands, showSubscriptions, onAdded }: { commands: AiCommands; showSubscriptions: boolean; onAdded: () => void }) {
  const [kind, setKind] = useState<ProviderKind>("anthropic");
  const [key, setKey] = useState("");
  const [url, setUrl] = useState("http://localhost:11434/v1");
  const [error, setError] = useState<string | null>(null);
  const [signIn, setSignIn] = useState<SignInStart | null>(null);
  const [code, setCode] = useState("");
  const [copied, setCopied] = useState(false);
  // Bumped on cancel and on each new attempt, so a stale wait is ignored.
  const attempt = useRef(0);
  const spec = KINDS.find((k) => k.kind === kind);
  const subscription = kind === "chatgpt_subscription" || kind === "claude_subscription";
  const label = KINDS.find((k) => k.kind === kind)?.label.replace(/ \(.*$/, "") ?? (kind === "chatgpt_subscription" ? "ChatGPT" : "Claude");

  const reset = () => {
    setKey("");
    setSignIn(null);
    setCode("");
  };
  const finish = async (n: number, pasted: string) => {
    try {
      await commands.signInFinish(kind, pasted);
      if (n !== attempt.current) return;
      reset();
      onAdded();
    } catch (e) {
      if (n !== attempt.current) return;
      setSignIn(null);
      setError(errorMessage(e));
    }
  };
  const add = async () => {
    setError(null);
    const n = ++attempt.current;
    if (subscription) {
      if (signIn?.method === "browser" && signIn.paste) return finish(n, code.trim());
      try {
        const start = await commands.signInStart(kind);
        if (n !== attempt.current) return;
        setSignIn(start);
        // Writer finishes by itself unless the page shows a code to paste.
        if (!(start.method === "browser" && start.paste)) void finish(n, "");
      } catch (e) {
        setError(errorMessage(e));
      }
      return;
    }
    try {
      await commands.addProvider({
        kind,
        label,
        baseUrl: spec?.needs.includes("url") ? url.trim() : null,
        apiKey: spec?.needs.includes("key") && key.trim() ? key.trim() : null,
      });
      reset();
      onAdded();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  const cancel = () => {
    attempt.current++;
    void commands.signInCancel(kind);
    setSignIn(null);
    setCode("");
  };
  const waiting = subscription && signIn !== null && !(signIn.method === "browser" && signIn.paste);
  const ready = subscription ? !waiting && (!signIn || code.trim()) : spec?.needs === "url" ? url.trim() : spec?.needs === "url+key" ? url.trim() : key.trim();
  const who = kind === "claude_subscription" ? "Claude" : "ChatGPT";

  return (
    <div className="space-y-2 rounded-lg border border-dashed border-[color-mix(in_srgb,var(--color-ink)_15%,transparent)] p-3">
      <select
        className={`${input} w-full`}
        value={kind}
        onChange={(e) => {
          if (signIn) cancel();
          setKind(e.target.value as ProviderKind);
          setError(null);
        }}
        aria-label="Provider"
      >
        {KINDS.map((k) => (
          <option key={k.kind} value={k.kind}>
            {k.label}
          </option>
        ))}
        {showSubscriptions && <option value="chatgpt_subscription">ChatGPT subscription (sign in)</option>}
        {showSubscriptions && <option value="claude_subscription">Claude subscription (sign in)</option>}
      </select>
      {spec?.needs.includes("url") && (
        <input className={`${input} w-full`} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="Server address" aria-label="Server address" />
      )}
      {spec?.needs.includes("key") && (
        <input
          className={`${input} w-full`}
          type="password"
          autoComplete="off"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          placeholder={spec.needs === "url+key" ? "API key (optional)" : "API key"}
          aria-label="API key"
        />
      )}
      {subscription && (
        <p className="text-[12px] text-ink-faint">
          Subscription access is subject to {who}'s terms, and providers can tell third-party apps apart from their own. API keys are the supported way.
        </p>
      )}
      {signIn?.method === "device_code" && (
        <div className="space-y-1 text-[12px]">
          <p>
            In the browser page that opened ({signIn.verificationUrl}), enter this code:
          </p>
          <p className="flex items-center gap-2">
            <span className="font-mono text-[15px] font-semibold tracking-wider">{signIn.userCode}</span>
            <button
              type="button"
              className={link}
              onClick={() => navigator.clipboard.writeText(signIn.userCode).then(() => setCopied(true))}
            >
              {copied ? "Copied" : "Copy"}
            </button>
          </p>
          <p className="text-ink-faint">Waiting for you to approve it… Writer continues by itself.</p>
        </div>
      )}
      {signIn?.method === "browser" &&
        (signIn.paste ? (
          <>
            <p className="text-[12px]">Sign in in the browser window that opened, then paste the code it shows.</p>
            <input className={`${input} w-full`} value={code} onChange={(e) => setCode(e.target.value)} placeholder="Code" aria-label="Sign-in code" />
          </>
        ) : (
          <p className="text-[12px]">Finish signing in to {who} in your browser. Writer continues by itself.</p>
        ))}
      <div className="flex items-center justify-between gap-2">
        <span className="text-[12px] text-ink-faint">
          {subscription ? "Tokens are kept in the macOS Keychain." : "Keys are kept in the macOS Keychain, never in a file."}
        </span>
        <span className="flex gap-2">
          {signIn && (
            <button type="button" className={button} onClick={cancel}>
              Cancel
            </button>
          )}
          {!waiting && (
            <button type="button" className={button} disabled={!ready} onClick={add}>
              {subscription ? (signIn ? "Finish" : `Sign in with ${who}`) : "Add"}
            </button>
          )}
        </span>
      </div>
      {error && <p className="text-[12px] text-[#b4532a]">{error}</p>}
    </div>
  );
}

export function AiSettings({ ai, onChange, commands = aiCommands }: Props) {
  const [providers, setProviders] = useState<ProviderInfo[] | null>(null);
  const [memories, setMemories] = useState<MemoryInfo[]>([]);
  const [thresholds, setThresholds] = useState<Threshold[]>([]);
  const [tests, setTests] = useState<Record<string, { ok: boolean; message: string } | "running">>({});
  const [searchKey, setSearchKey] = useState("");
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [p, m, t] = await Promise.all([commands.providers(), commands.memoryList(), commands.thresholds()]);
      setProviders(p);
      setMemories(m);
      setThresholds(t);
      setProblem(null);
    } catch (e) {
      setProviders([]);
      setProblem(`Writer couldn't reach its AI service: ${errorMessage(e)}`);
    }
  }, [commands]);
  useEffect(() => void load(), [load]);

  /** Runs a command, showing its error in the tab instead of dropping it. */
  const attempt = async (run: () => Promise<unknown>) => {
    try {
      await run();
      setProblem(null);
    } catch (e) {
      setProblem(errorMessage(e));
    }
  };

  const hasProvider = (providers?.length ?? 0) > 0;
  const on = ai.enabled && hasProvider;
  const models = (id: string) => providers?.find((p) => p.id === id)?.models ?? [];
  const modelPicker = (which: "ambientModel" | "onDemandModel", label: string, help: string) => {
    const current = ai[which];
    const provider = current.provider || providers?.[0]?.id || "";
    return (
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-3 text-[13px]">
          <span>{label}</span>
          <span className="flex gap-1.5">
            <select
              className={input}
              value={provider}
              aria-label={`${label}: provider`}
              onChange={(e) => onChange({ [which]: { provider: e.target.value, model: models(e.target.value)[0] ?? "" } })}
            >
              {providers?.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
            {models(provider).length > 0 ? (
              <select
                className={`${input} w-44`}
                value={current.model || models(provider)[0]}
                aria-label={`${label}: model`}
                onChange={(e) => onChange({ [which]: { provider, model: e.target.value } })}
              >
                {models(provider).map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            ) : (
              // Local servers have no model list: the writer names the model.
              <input
                key={`${which}-${provider}`}
                className={`${input} w-44`}
                defaultValue={current.model}
                placeholder="Model name"
                aria-label={`${label}: model`}
                onBlur={(e) => e.target.value.trim() !== current.model && onChange({ [which]: { provider, model: e.target.value.trim() } })}
              />
            )}
          </span>
        </div>
        <p className="text-[12px] text-ink-faint">{help}</p>
      </div>
    );
  };
  const raised = thresholds.filter((t) => t.current > t.base + 1e-9);

  return (
    <div className="font-sans text-[13px] leading-[1.45] text-ink">
      <Section title="AI" note="Off by default. With AI off, Writer makes no network requests.">
        <Toggle
          label="Use AI"
          help={hasProvider ? "Turns on the reviewers, edits and research you choose below." : "Add a provider below first."}
          checked={on}
          disabled={!hasProvider}
          onChange={(enabled) => onChange({ enabled })}
        />
        {problem && <p className="text-[12px] text-[#b4532a]">{problem}</p>}
      </Section>

      <Section title="Providers" note="Where Writer sends text for review. Only the passage under review and a little context are sent.">
        {providers?.map((p) => {
          const test = tests[p.id];
          return (
            <div key={p.id} className="flex items-center gap-2">
              <span className="min-w-0 flex-1">
                <span className="block truncate">{p.label}</span>
                <span className="block truncate text-[12px] text-ink-faint">
                  {p.kind === "claude_subscription" || p.kind === "chatgpt_subscription"
                    ? p.signedIn
                      ? "Signed in"
                      : "Signed out; sign out and sign in again"
                    : (p.baseUrl ?? (p.signedIn ? "Key in Keychain" : "No key"))}
                  {test && test !== "running" && <span className={test.ok ? "text-[#2f6f4f]" : "text-[#b4532a]"}> · {test.message}</span>}
                </span>
              </span>
              <button
                type="button"
                className={button}
                disabled={test === "running"}
                onClick={async () => {
                  setTests((t) => ({ ...t, [p.id]: "running" }));
                  const result = await commands.testProvider(p.id).catch((e) => ({ ok: false, message: errorMessage(e) }));
                  setTests((t) => ({ ...t, [p.id]: result }));
                }}
              >
                {test === "running" ? "Testing…" : "Test connection"}
              </button>
              <button
                type="button"
                className={link}
                onClick={() => attempt(() => commands.removeProvider(p.id)).then(load)}
              >
                {p.kind === "claude_subscription" || p.kind === "chatgpt_subscription" ? "Sign out" : "Remove"}
              </button>
            </div>
          );
        })}
        <AddProvider commands={commands} showSubscriptions={ai.showSubscriptionSignIn} onAdded={load} />
        <Toggle
          label="Show subscription sign-in"
          help="Lets you sign in with a ChatGPT or Claude subscription. Subscription access remains subject to each provider's terms, and providers can tell third-party apps apart from their own. API keys and local models are the supported way."
          checked={ai.showSubscriptionSignIn}
          onChange={(showSubscriptionSignIn) => onChange({ showSubscriptionSignIn })}
        />
      </Section>

      {hasProvider && (
        <Section title="Models">
          {modelPicker("ambientModel", "While you write", "A small, fast model keeps ambient review cheap.")}
          {modelPicker("onDemandModel", "When you ask", "Used for ⌘J edits, Review this paragraph and research.")}
        </Section>
      )}

      <Section title="Reviewers" note="Each comments only when it finds something worth saying; most passages get no comment.">
        {(Object.keys(REVIEWER_NAMES) as ReviewerId[]).map((id) => (
          <Toggle
            key={id}
            label={REVIEWER_NAMES[id]}
            help={REVIEWER_HELP[id]}
            checked={ai.reviewers[id]}
            disabled={!on || (id === "sources" && !ai.research.enabled)}
            onChange={(v) => onChange({ reviewers: { [id]: v } })}
          />
        ))}
      </Section>

      <Section title="Review while I write" note="Reviews a paragraph once you finish it. Without this, reviews run only when you ask (⌘⇧R).">
        <Toggle label="Ambient review" checked={ai.ambient.enabled} disabled={!on} onChange={(enabled) => onChange({ ambient: { enabled } })} />
        <NumberField label="Reviews per hour, at most" value={ai.ambient.maxRunsPerHour} min={1} onChange={(maxRunsPerHour) => onChange({ ambient: { maxRunsPerHour } })} />
        <NumberField label="Reviews at once" value={ai.ambient.maxConcurrent} min={1} onChange={(maxConcurrent) => onChange({ ambient: { maxConcurrent } })} />
        <NumberField
          label="Tokens per day, at most"
          value={ai.ambient.dailyTokenBudget}
          min={1000}
          step={10000}
          onChange={(dailyTokenBudget) => onChange({ ambient: { dailyTokenBudget } })}
        />
      </Section>

      <Section title="Research" note="Scholarly search (OpenAlex and arXiv) needs no key. General web search uses your own account with a search service.">
        <Toggle label="Research and source finding" checked={ai.research.enabled} disabled={!on} onChange={(enabled) => onChange({ research: { enabled } })} />
        <label className="flex items-center justify-between gap-3">
          <span>Web search</span>
          <select
            className={input}
            value={ai.research.webSearch}
            onChange={(e) => onChange({ research: { webSearch: e.target.value as AiSettings["research"]["webSearch"] } })}
          >
            {SEARCH.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        {ai.research.webSearch === "searxng" && (
          <input
            className={`${input} w-full`}
            defaultValue={ai.research.webSearchUrl}
            placeholder="https://searx.example.org"
            aria-label="SearXNG address"
            onBlur={(e) => onChange({ research: { webSearchUrl: e.target.value.trim() } })}
          />
        )}
        {ai.research.webSearch !== "none" && ai.research.webSearch !== "searxng" && (
          <div className="flex gap-2">
            <input
              className={`${input} flex-1`}
              type="password"
              autoComplete="off"
              value={searchKey}
              onChange={(e) => setSearchKey(e.target.value)}
              placeholder={ai.research.webSearchKey ? "Key saved in Keychain" : "API key"}
              aria-label="Search service key"
            />
            <button
              type="button"
              className={button}
              disabled={!searchKey.trim()}
              onClick={() =>
                attempt(async () => {
                  await commands.setSearchKey(ai.research.webSearch, searchKey.trim());
                  setSearchKey("");
                  onChange({ research: { webSearchKey: true } });
                })
              }
            >
              Save key
            </button>
          </div>
        )}
        <NumberField
          label="Researchers at once"
          value={ai.research.maxResearchersAtOnce}
          min={1}
          onChange={(maxResearchersAtOnce) => onChange({ research: { maxResearchersAtOnce } })}
        />
      </Section>

      <Section title="Memory" note="What the AI knows about you and your work. Writer never shows a model anything that isn't listed here.">
        <Toggle label="Use memory in reviews" checked={ai.memory.enabled} onChange={(enabled) => onChange({ memory: { enabled } })} />
        <Toggle
          label="Learn from my decisions"
          help="Comments you dismiss often become rarer, and Writer may ask to remember a preference."
          checked={ai.memory.learnFromDecisions}
          onChange={(learnFromDecisions) => onChange({ memory: { learnFromDecisions } })}
        />
        {memories.length > 0 && (
          <ul className="divide-y divide-[color-mix(in_srgb,var(--color-ink)_8%,transparent)] rounded-lg border border-[color-mix(in_srgb,var(--color-ink)_12%,transparent)]">
            {memories.map((m) => (
              <li key={m.id} className="flex items-center gap-2 px-3 py-1.5">
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{m.preview}</span>
                  <span className="text-[11px] text-ink-faint">
                    {m.kind} · {m.scope === "personal" ? "personal" : m.scope.replace(/^project:/, "project ")} · {m.updated}
                  </span>
                </span>
                <button type="button" className={link} onClick={() => attempt(() => commands.memoryOpen(m.id))}>
                  Open
                </button>
                <button
                  type="button"
                  className={link}
                  onClick={() => attempt(() => commands.memoryDelete(m.id)).then(load)}
                >
                  Delete
                </button>
              </li>
            ))}
          </ul>
        )}
        {raised.map((t) => (
          <div key={`${t.reviewer}\t${t.kind}`} className="flex items-center gap-2 text-[12px]">
            <span className="flex-1 text-ink-faint">
              Writer flags fewer {t.kind.replace(/[_-]+/g, " ")} comments from {REVIEWER_NAMES[t.reviewer as ReviewerId] ?? t.reviewer} because you dismissed most
              of them.
            </span>
            <button
              type="button"
              className={link}
              onClick={() => attempt(() => commands.resetThreshold(t.reviewer, t.kind)).then(load)}
            >
              Reset
            </button>
          </div>
        ))}
      </Section>
    </div>
  );
}
