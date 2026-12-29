import { useId, useLayoutEffect, useRef, useState, type ChangeEvent } from "react";
import {
  BLOCK_LABELS, defaultBlock, METRIC_LABELS, validateWidgets, WIDGET_LIMITS, WIDGET_TEMPLATES,
  type Widget, type WidgetBlock,
} from "./widgets";

const button = "rounded-md border border-ink/15 px-2 py-1 text-[12px] hover:bg-ink/5";
const icon = "grid size-7 place-items-center rounded text-[16px] leading-none text-ink/80 enabled:hover:bg-ink/10 disabled:opacity-30";

function blockName(block: WidgetBlock) {
  return block.kind === "stat" ? METRIC_LABELS[block.metric] : BLOCK_LABELS[block.kind];
}

function summary(widget: Widget) {
  return widget.blocks.map(blockName).join(" · ");
}

/** Rows have positions, not persistent IDs. Keep keyboard focus with the
 * moved item (or its neighbor on removal), even for identical blocks. */
function useRows<T>(items: T[], onChange: (next: T[]) => void) {
  const prefix = useId();
  const id = (key: string | number) => `${prefix}-${key}`;
  const pending = useRef("");
  const focus = (key: string | number) => { pending.current = id(key); };
  useLayoutEffect(() => {
    if (!pending.current) return;
    const field = document.getElementById(pending.current);
    pending.current = "";
    field?.focus();
    if (field instanceof HTMLInputElement) field.select();
  });

  function controls(index: number, name: string, removable = true) {
    const inside = (i: number) => i >= 0 && i < items.length;
    function move(to: number, direction: number) {
      const next = items.slice();
      [next[index], next[to]] = [next[to], next[index]];
      focus(inside(to + direction) ? `${to}-${direction}` : to);
      onChange(next);
    }
    function remove() {
      const next = items.filter((_, i) => i !== index);
      focus(next.length ? Math.min(index, next.length - 1) : "add");
      onChange(next);
    }
    return (
      <div className="flex shrink-0">
        {[-1, 1].map((direction) => {
          const to = index + direction;
          const label = `Move ${name} ${direction < 0 ? "up" : "down"}`;
          return (
            <button key={direction} id={id(`${index}-${direction}`)} type="button" className={icon}
              aria-label={label} title={label} disabled={!inside(to)} onClick={() => move(to, direction)}>
              {direction < 0 ? "↑" : "↓"}
            </button>
          );
        })}
        <button type="button" className={icon} aria-label={`Remove ${name}`} onClick={remove}
          title={removable ? `Remove ${name}` : "Keep at least one block"} disabled={!removable}>×</button>
      </div>
    );
  }
  return { id, focus, controls };
}

// An edit returns a validation message, or undefined if it was applied.
type Edit<T> = (next: T) => string | undefined;

/** Only invalid drafts live here. Clearing a field to retype it shouldn't
 * clear the preview, and leaving it empty restores the last valid value. */
function Field({ id, label, value, limit, edit }: {
  id?: string; label: string; value: string | number; limit: "title" | "text" | "minutes" | "target"; edit: Edit<string>;
}) {
  const [draft, setDraft] = useState<{ text: string; error: string }>();
  const errorId = useId();
  const props = {
    id, required: true, "aria-label": label, "aria-invalid": !!draft,
    "aria-describedby": draft ? errorId : undefined,
    value: draft?.text ?? value,
    onChange(e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) {
      const text = e.currentTarget.value;
      const error = edit(text);
      setDraft(error ? { text, error } : undefined);
    },
    onBlur: () => setDraft(undefined),
  };
  return (
    <div>
      {limit === "text" ? (
        <textarea {...props} rows={3} maxLength={WIDGET_LIMITS.text} className="block w-full resize-y" />
      ) : (
        <label className="flex items-center justify-between gap-2 text-[12px]">
          {label}
          {limit === "title" ? (
            <input {...props} type="text" maxLength={WIDGET_LIMITS.title} className="min-w-0 flex-1" />
          ) : (
            <input {...props} type="number" min={1} max={WIDGET_LIMITS[limit]} step={1} className="w-28 text-right" />
          )}
        </label>
      )}
      {draft && <p id={errorId} role="status" className="mt-1 text-[12px]">{draft.error}</p>}
    </div>
  );
}

function BlockFields({ block, edit }: { block: WidgetBlock; edit: Edit<WidgetBlock> }) {
  switch (block.kind) {
    case "stat":
      return (
        <label className="flex items-center justify-between gap-2 text-[12px]">
          Metric
          <select aria-label="Document metric" value={block.metric} className="min-w-0"
            onChange={(e) => edit({ kind: "stat", metric: e.target.value as keyof typeof METRIC_LABELS })}>
            {Object.entries(METRIC_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
      );
    case "goal":
      return <Field label="Target words" limit="target" value={block.target} edit={(v) => edit({ kind: "goal", target: Number(v) })} />;
    case "timer":
      return <Field label="Minutes" limit="minutes" value={block.minutes} edit={(v) => edit({ kind: "timer", minutes: Number(v) })} />;
    case "text":
      return <Field label="Text" limit="text" value={block.text} edit={(text) => edit({ kind: "text", text })} />;
    case "sections":
      return (
        <label className="flex items-center gap-2 text-[12px]">
          <input type="checkbox" checked={block.chart} onChange={(e) => edit({ kind: "sections", chart: e.target.checked })} />
          Show word count bars
        </label>
      );
    case "session":
      return <p className="text-[12px] text-ink/70">Net words and time since the last reset.</p>;
    case "divider":
      return null;
  }
}

function BlockType({ id, label, value, onChange }: {
  id?: string; label: string; value: WidgetBlock["kind"]; onChange(kind: WidgetBlock["kind"]): void;
}) {
  return (
    <select id={id} aria-label={label} className="min-w-0 flex-1" value={value}
      onChange={(e) => onChange(e.target.value as WidgetBlock["kind"])}>
      {Object.entries(BLOCK_LABELS).map(([kind, name]) => <option key={kind} value={kind}>{name}</option>)}
    </select>
  );
}

function Blocks({ blocks, edit }: { blocks: WidgetBlock[]; edit: Edit<WidgetBlock[]> }) {
  const rows = useRows(blocks, edit);
  const [kind, setKind] = useState<WidgetBlock["kind"]>("stat");
  function add() {
    rows.focus(blocks.length);
    edit([...blocks, defaultBlock(kind)]);
  }
  return (
    <>
      <ol aria-label="Blocks" className="space-y-1.5">
        {blocks.map((block, i) => {
          const replace = (next: WidgetBlock) => edit(blocks.map((b, j) => i === j ? next : b));
          const name = `block ${i + 1} (${blockName(block)})`;
          return (
            <li key={i} aria-label={name} className="space-y-1.5 rounded-md bg-ink/5 p-2">
              <div className="flex items-center gap-1">
                <BlockType id={rows.id(i)} label={`Block ${i + 1} type`} value={block.kind} onChange={(v) => replace(defaultBlock(v))} />
                {rows.controls(i, name, blocks.length > 1)}
              </div>
              <BlockFields key={block.kind} block={block} edit={replace} />
            </li>
          );
        })}
      </ol>
      {blocks.length < WIDGET_LIMITS.blocks ? (
        <div className="flex items-center gap-2">
          <BlockType label="Block to add" value={kind} onChange={setKind} />
          <button type="button" className={`${button} shrink-0`} onClick={add}>Add block</button>
        </div>
      ) : <p className="text-[12px] text-ink/70">Up to {WIDGET_LIMITS.blocks} blocks per widget.</p>}
    </>
  );
}

export function WidgetEditor({ widgets, onChange }: { widgets: Widget[]; onChange(widgets: Widget[]): void }) {
  const [open, setOpen] = useState(0);
  function apply(next: Widget[]) {
    let checked: Widget[];
    try {
      checked = validateWidgets(next); // Also gives each added preset an independent copy.
    } catch (error) {
      return error instanceof Error ? error.message : "Invalid widget.";
    }
    onChange(checked);
  }
  const rows = useRows(widgets, (next) => {
    setOpen(next.indexOf(widgets[open]));
    apply(next);
  });
  function add(widget: Widget) {
    setOpen(widgets.length);
    rows.focus("title");
    apply([...widgets, widget]);
  }
  function edit(index: number, widget: Widget) {
    return apply(widgets.map((w, i) => i === index ? widget : w));
  }
  return (
    <div className="space-y-2">
      {widgets.length ? (
        <ol aria-label="Widgets" className="space-y-1.5">
          {widgets.map((widget, i) => (
            <li key={i} className="rounded-lg border border-ink/15">
              <div className="flex items-center gap-1 p-1">
                <button id={rows.id(i)} type="button" aria-expanded={open === i} onClick={() => setOpen(open === i ? -1 : i)}
                  className="flex min-w-0 flex-1 items-center gap-2 rounded px-1.5 py-1 text-left hover:bg-ink/5">
                  <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden className={`shrink-0 ${open === i ? "rotate-90" : ""}`}>
                    <path d="M2 1l4 3-4 3z" fill="currentColor" />
                  </svg>
                  <span className="min-w-0">
                    <span className="sr-only">Widget {i + 1}: </span>
                    <span className="block truncate font-medium">{widget.title}</span>
                    {open !== i && <span className="block truncate text-[12px] text-ink/70">{summary(widget)}</span>}
                  </span>
                </button>
                {rows.controls(i, `widget ${i + 1} (${widget.title})`)}
              </div>
              {open === i && (
                <div className="space-y-2 px-2 pb-2">
                  <Field id={rows.id("title")} label="Title" limit="title" value={widget.title} edit={(title) => edit(i, { ...widget, title })} />
                  <Blocks blocks={widget.blocks} edit={(blocks) => edit(i, { ...widget, blocks })} />
                </div>
              )}
            </li>
          ))}
        </ol>
      ) : <p className="text-[12px] text-ink/70">Start with a preset or combine blocks in a custom widget.</p>}
      {widgets.length < WIDGET_LIMITS.widgets ? (
        <div className="grid grid-cols-2 gap-1.5">
          <button id={rows.id("add")} type="button" className={`${button} bg-ink/5 font-medium`} aria-label="Add custom widget"
            onClick={() => add({ title: "My widget", blocks: [defaultBlock("stat")] })}>+ Custom widget</button>
          {WIDGET_TEMPLATES.map((template) => (
            <button key={template.title} type="button" className={button} title={summary(template)}
              aria-label={`Add ${template.title} widget`} onClick={() => add(template)}>+ {template.title}</button>
          ))}
        </div>
      ) : <p className="text-[12px] text-ink/70">Up to {WIDGET_LIMITS.widgets} widgets per workspace.</p>}
    </div>
  );
}
