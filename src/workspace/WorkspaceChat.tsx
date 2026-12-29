import { useEffect, useRef, useState, type ReactNode } from "react";
import { errorMessage, windows } from "../platform/commands";
import { PANEL_IDS, PANELS, type Workspace } from "./model";
import { CATALOG } from "./operations";

const starters = [
  "Move the outline to the right",
  "Give me cream paper and a serif font",
  "Set a 1,000-word goal",
];

// Describe what the validator actually accepted, never the model's raw output.
function describe(before: Workspace, after: Workspace) {
  const changes: string[] = [];
  for (const id of PANEL_IDS) {
    const a = before.panels[id], b = after.panels[id];
    const label = PANELS[id].title.toLowerCase();
    if (b.mode === "hidden" && a.mode !== b.mode) changes.push(`Hid the ${label}.`);
    else if (b.mode !== "hidden" && (a.mode === "hidden" || a.side !== b.side)) changes.push(`Placed the ${label} on the ${b.side}.`);
    else if (a.mode !== b.mode) changes.push(`Changed how the ${label} appears.`);
    if (a.width !== b.width) changes.push(`Resized the ${label} to ${b.width} px.`);
  }
  if (before.tabs !== after.tabs) changes.push("Changed when tabs appear.");
  if (JSON.stringify(before.appearance) !== JSON.stringify(after.appearance)) changes.push("Updated the page style.");
  if (JSON.stringify(before.toolbar) !== JSON.stringify(after.toolbar)) changes.push("Updated the formatting bar.");
  if (JSON.stringify(before.status) !== JSON.stringify(after.status)) {
    const goal = after.status.items.includes("word-goal") &&
      (before.status.goal !== after.status.goal || !before.status.items.includes("word-goal"));
    changes.push(goal ? `Set the goal to ${after.status.goal.toLocaleString()} ${after.status.goal === 1 ? "word" : "words"}.` : "Updated the status line.");
  }
  if (JSON.stringify(before.widgets) !== JSON.stringify(after.widgets)) changes.push("Updated your widgets.");
  return changes.join(" ") || "Your preview already matches that request.";
}

interface Props {
  profile: Workspace;
  aiEnabled: boolean;
  visible: boolean;
  sending: boolean;
  suggest(request: string): Promise<Workspace | undefined>;
  preview(json: string): Workspace | undefined;
  onError(message: string): void;
  examples: ReactNode;
}

/** Local to one Customize session. Every follow-up starts from the current
 * preview. The transcript is neither part of the profile nor model input. */
export function WorkspaceChat({ profile, aiEnabled, visible, sending, suggest, preview, onError, examples }: Props) {
  const [turns, setTurns] = useState<{ request: string; reply: string }[]>([]);
  const [draft, setDraft] = useState("");
  const [external, setExternal] = useState(false);
  const [json, setJSON] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (visible && log.current) log.current.scrollTop = turns.length || sending ? log.current.scrollHeight : 0;
    // A disabled fieldset drops focus during a request. Don't pull the writer
    // out of the editor or a different tab if they moved on while waiting.
    if (visible && !sending && document.activeElement === document.body) input.current?.focus({ preventScroll: true });
  }, [turns, sending, visible, external]);

  function record(request: string, next: Workspace) {
    setTurns((old) => [...old.slice(-19), { request, reply: describe(profile, next) }]);
    setDraft("");
  }
  async function send() {
    const request = draft.trim();
    if (!request || sending || !aiEnabled) return;
    const next = await suggest(request);
    if (next) record(request, next);
  }

  if (!visible) return null;
  if (external) return (
    <div>
      <button type="button" className="ws-quiet" onClick={() => setExternal(false)}>← Back to chat</button>
      <p className="my-2">Copy the instructions, request and layout to your assistant. Review any widget text before sharing.</p>
      <textarea rows={5} aria-label="Workspace instructions and layout" readOnly onFocus={(e) => e.target.select()}
        value={`${CATALOG}\nCurrent layout: ${JSON.stringify(profile)}\nRequest: ${draft.trim()}`} />
      <textarea rows={4} maxLength={65536} aria-label="Workspace operations" placeholder="Paste JSON operations…" value={json} onChange={(e) => setJSON(e.target.value)} />
      <button type="button" className="ws-button" disabled={!json.trim()} onClick={() => {
        const next = preview(json);
        if (next) {
          record(draft.trim() || "Pasted changes", next);
          setJSON("");
          setExternal(false);
        }
      }}>Preview changes</button>
    </div>
  );

  return (
    <div className="ws-chat">
      <div className="ws-chat-scroll" ref={log}>
        {!turns.length && !sending && (
          <div className="ws-welcome">
            <h3>What would you like to change?</h3>
            <p>Describe your ideal writing space. You can preview changes before you save.</p>
            {aiEnabled ? (
              <div className="ws-starters">
                {starters.map((text) => (
                  <button type="button" key={text} className="ws-button" onClick={() => {
                    setDraft((value) => value.trim() ? `${value.trimEnd()}\n${text}`.slice(0, 2000) : text);
                    input.current?.focus();
                  }}>{text}</button>
                ))}
              </div>
            ) : examples}
          </div>
        )}
        <div role="log" aria-label="Workspace chat" aria-relevant="additions">
          {turns.map(({ request, reply }, i) => (
            <div key={i}>
              <p className="ws-message"><span className="sr-only">You: </span>{request}</p>
              <p className="ws-reply">{reply}</p>
            </div>
          ))}
          {sending && <p className="ws-message">{draft.trim()}</p>}
        </div>
      </div>
      <form className="ws-composer" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <textarea ref={input} rows={2} maxLength={2000} aria-label="Describe a change"
          placeholder={turns.length ? "What else would you change?" : "Describe a change…"}
          value={sending ? "" : draft} onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (aiEnabled && e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
              e.preventDefault();
              if (!e.repeat) void send();
            }
          }} />
        <div className="flex items-center justify-between gap-1">
          <button type="button" className="ws-quiet" onClick={() => setExternal(true)}>Use an external assistant</button>
          {aiEnabled ? (
            <button type="submit" className="ws-send" aria-label="Send" title="Send (Enter) · New line (Shift+Enter)" disabled={!draft.trim() || sending}>
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8 13V3M3 8l5-5 5 5" /></svg>
            </button>
          ) : (
            <button type="button" className="ws-button" onClick={() => void windows.openSettings("ai").catch((e) => onError(errorMessage(e)))}>Set up AI…</button>
          )}
        </div>
      </form>
    </div>
  );
}
