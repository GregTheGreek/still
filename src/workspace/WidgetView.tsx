// Only this binding layer talks to the tab. A block can display counts,
// navigate to a heading or operate a local clock; it never gets the editor.
import { memo, useCallback, useEffect, useMemo, useState } from "react";
import type { Editor, Stats } from "../editor/editor-handle";
import { METRIC_LABELS, type Widget, type WidgetBlock } from "./widgets";

type Items = ReturnType<Editor["sections"]>;
type Counts = Pick<Stats, keyof typeof METRIC_LABELS>;
const EMPTY: Items = [];

interface Bindings {
  active: boolean;
  counts: Counts | null;
  session: number;
  sections: { items: Items; longest: number; top: number };
  current: number;
  jump(index: number): void;
}

function useBindings(widgets: Widget[], editor: Editor | null, active: boolean): Bindings {
  const blocks = widgets.flatMap((w) => w.blocks);
  const hasSession = blocks.some((b) => b.kind === "session");
  const hasCounts = hasSession || blocks.some((b) => b.kind === "stat" || b.kind === "goal");
  const hasSections = blocks.some((b) => b.kind === "sections");
  const [counts, setCounts] = useState<Counts | null>(null);
  const [session, setSession] = useState(0);
  const [items, setItems] = useState<Items>(EMPTY);
  const [current, setCurrent] = useState(-1);

  useEffect(() => {
    if (!editor || !hasCounts) setCounts(null);
    if (!editor || !hasSections) setItems(EMPTY);
    if (!editor || editor.view.isDestroyed || (!hasCounts && !hasSections) || (!active && !hasSession)) return;
    let headings: Items = [];
    const locate = () => {
      const caret = editor.caret();
      let i = -1;
      while (i + 1 < headings.length && headings[i + 1].pos < caret) i++;
      setCurrent(i);
    };
    const readSections = () => {
      headings = editor.sections();
      setItems(headings);
      locate();
    };
    if (active && hasCounts) setCounts(editor.documentStats());
    if (active && hasSections) readSections();
    // The file can arrive after the widget mounts, even in a background
    // tab. Its initial contents aren't words written during this session.
    const stop = editor.onUpdate((reason) => {
      if (reason === "load" && hasSession) {
        setSession((n) => n + 1);
        if (!active) setCounts(null);
      }
      if (!active) return;
      if (hasCounts && reason !== "selection") setCounts(editor.documentStats());
      if (hasSections && reason === "load") readSections();
      if (hasSections && reason === "selection") locate();
    });
    // Share one snapshot across all sections blocks. Never walk the document
    // for a keystroke or a timer tick; the editor also caches unchanged blocks.
    const stopIdle = active && hasSections ? editor.onIdle(500, readSections) : undefined;
    return () => {
      stop();
      stopIdle?.();
    };
  }, [active, editor, hasCounts, hasSections, hasSession]);

  const jump = useCallback((index: number) => {
    if (!active || !editor || editor.view.isDestroyed) return;
    // An edit while waiting for idle can move a heading or delete it.
    // Never dispatch a stale ProseMirror position from the snapshot.
    const live = editor.outline()[index];
    const shown = items[index];
    if (live && live.text === shown.text && live.level === shown.level) editor.jumpTo(live.pos);
  }, [active, editor, items]);

  const sections = useMemo(() => ({
    items,
    longest: items.reduce((n, h) => Math.max(n, h.words), 1),
    top: items.reduce((n, h) => Math.min(n, h.level), 6),
  }), [items]);
  return { active, counts, session, sections, current, jump };
}

export const Widgets = memo(function Widgets({ widgets, editor, active }: { widgets: Widget[]; editor: Editor | null; active: boolean }) {
  const data = useBindings(widgets, editor, active);
  return (
    <div className="flex min-w-0 flex-col gap-3 px-3 py-2 font-sans text-[12px] leading-snug text-ink tabular-nums" inert={!active}>
      {widgets.map((widget, i) => (
        <section key={`${i}:${widget.title}`} aria-label={widget.title} className="min-w-0 space-y-2 rounded-xl border border-ink/10 p-3">
          <h3 className="text-[11px] font-semibold tracking-[0.06em] wrap-anywhere text-ink/60 uppercase">{widget.title}</h3>
          {widget.blocks.map((block, j) => <Block key={`${j}:${block.kind}`} block={block} data={data} />)}
        </section>
      ))}
    </div>
  );
});

function Block({ block, data }: { block: WidgetBlock; data: Bindings }) {
  switch (block.kind) {
    case "stat":
      return (
        <dl className="flex flex-wrap items-baseline justify-between gap-x-2">
          <dt className="text-ink/70">{METRIC_LABELS[block.metric]}</dt>
          <dd>{data.counts ? data.counts[block.metric].toLocaleString() + (block.metric === "minutes" ? " min" : "") : "—"}</dd>
        </dl>
      );
    case "goal":
      return data.counts && <Goal words={data.counts.words} target={block.target} />;
    case "sections":
      return <Sections sections={data.sections} current={data.current} chart={block.chart} jump={data.jump} />;
    case "timer":
      return <Timer key={block.minutes} minutes={block.minutes} active={data.active} />;
    case "session":
      return data.counts && <Session key={data.session} words={data.counts.words} active={data.active} />;
    case "text":
      return <p className="font-serif text-[14px] leading-relaxed wrap-anywhere whitespace-pre-wrap text-ink/85">{block.text}</p>;
    case "divider":
      return <hr className="border-ink/10" />;
  }
}

function Goal({ words, target }: { words: number; target: number }) {
  const progress = Math.min(words, target);
  return (
    <div className="space-y-1.5">
      <p className="text-ink/70">
        <span className="text-[18px] text-ink">{words.toLocaleString()}</span> of {target.toLocaleString()} {target === 1 ? "word" : "words"}
      </p>
      <div
        role="progressbar"
        aria-label="Document word goal"
        aria-valuemin={0}
        aria-valuemax={target}
        aria-valuenow={progress}
        className="h-1.5 overflow-hidden rounded-full bg-ink/10"
      >
        <div className="h-full rounded-full bg-[var(--color-accent,#3a7bd5)]" style={{ width: `${100 * progress / target}%` }} />
      </div>
      <p className="text-ink/65">{progress === target ? "Goal reached" : `${(target - words).toLocaleString()} to go`}</p>
    </div>
  );
}

const quiet = "rounded-md px-2 py-1 text-ink/70 hover:bg-ink/10 hover:text-ink";
const PAGE = 40;

const Sections = memo(function Sections({ sections, current, chart, jump }: Pick<Bindings, "sections" | "current" | "jump"> & { chart: boolean }) {
  const [limit, setLimit] = useState(PAGE);
  const { items, longest, top } = sections;
  if (!items.length) return <p className="text-ink/60">Add a heading to see sections.</p>;
  return (
    <nav aria-label="Document sections" className="-mx-1.5">
      <p className="flex justify-between px-1.5 text-[11px] text-ink/60" title="Body words up to the next heading">
        <span>Heading</span><span>Words</span>
      </p>
      {items.slice(0, limit).map((item, i) => (
        <button
          key={i}
          type="button"
          title={item.text}
          aria-current={current === i ? "location" : undefined}
          className="block w-full rounded-md px-1.5 py-1 text-left text-ink/70 hover:bg-ink/[0.07] hover:text-ink aria-[current=location]:bg-ink/5 aria-[current=location]:text-ink"
          onClick={() => jump(i)}
        >
          <span className="flex items-baseline justify-between gap-1.5">
            <span className="truncate" style={{ paddingLeft: `${(item.level - top) * 0.4}rem` }}>{item.text}</span>
            <span>{item.words.toLocaleString()}<span className="sr-only"> words</span></span>
          </span>
          {chart && (
            <span className="mt-1 block h-1 rounded-full bg-ink/[0.07]" aria-hidden>
              <span className="block h-full rounded-full bg-[var(--color-accent,#3a7bd5)] opacity-70" style={{ width: `${100 * item.words / longest}%` }} />
            </span>
          )}
        </button>
      ))}
      {limit < items.length && <button type="button" className={quiet} onClick={() => setLimit(limit + PAGE)}>Show more</button>}
    </nav>
  );
});

/** Wake on the next display boundary, even after resuming mid-minute.
 *  A zero delay means the clock is finished. */
function schedule(tick: (at: number) => number) {
  let timer: ReturnType<typeof setTimeout>;
  const run = () => {
    const delay = tick(Date.now());
    if (delay > 0) timer = setTimeout(run, delay);
  };
  run();
  return () => clearTimeout(timer);
}

/** Timers are per block, not persisted or shared between tabs. Wall-clock
 *  deadlines keep them accurate with no ticks while the tab is hidden. */
function Timer({ minutes, active }: { minutes: number; active: boolean }) {
  const duration = minutes * 60_000;
  const [clock, setClock] = useState<{ left: number } | { end: number } | null>(null);
  const [now, setNow] = useState(Date.now);
  const left = !clock ? duration : "left" in clock ? clock.left : Math.max(0, clock.end - now);
  const running = clock && "end" in clock && left > 0;
  useEffect(() => {
    if (!active || !clock || !("end" in clock)) return;
    return schedule((at) => {
      setNow(at);
      const ms = clock.end - at;
      return ms > 0 ? ms % 1000 || 1000 : 0;
    });
  }, [active, clock]);

  function toggle() {
    const at = Date.now();
    setNow(at);
    setClock(running ? { left: Math.max(0, clock.end - at) } : { end: at + (left || duration) });
  }

  const seconds = Math.ceil(left / 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span role="timer" aria-label="Time remaining" className="font-mono text-[23px]">{pad(Math.floor(seconds / 60))}:{pad(seconds % 60)}</span>
        {left === 0 && <span role="status">Time’s up</span>}
      </div>
      <div className="flex flex-wrap gap-1">
        <button type="button" onClick={toggle} className="rounded-md bg-ink px-2.5 py-1 text-paper hover:bg-ink/85">
          {running ? "Pause" : clock && left > 0 ? "Resume" : "Start"}
        </button>
        <button type="button" onClick={() => setClock(null)} className={quiet}>Reset</button>
      </div>
    </div>
  );
}

function Session({ words, active }: { words: number; active: boolean }) {
  const [start, setStart] = useState(() => ({ words, at: Date.now() }));
  const [minutes, setMinutes] = useState(0);
  useEffect(() => {
    if (!active) return;
    return schedule((at) => {
      const elapsed = Math.max(0, at - start.at);
      setMinutes(Math.floor(elapsed / 60_000));
      return 60_000 - elapsed % 60_000;
    });
  }, [active, start]);
  const change = words - start.words;
  return (
    <div>
      <dl className="grid grid-cols-[1fr_auto] gap-x-1 gap-y-1 text-right">
        <dt className="text-left text-ink/70">Elapsed</dt><dd>{minutes.toLocaleString()} min</dd>
        <dt className="text-left text-ink/70">Net words</dt><dd>{change > 0 ? "+" : ""}{change.toLocaleString()}</dd>
      </dl>
      <button type="button" className={`${quiet} mt-1 -ml-2`} onClick={() => setStart({ words, at: Date.now() })}>Reset session</button>
    </div>
  );
}
