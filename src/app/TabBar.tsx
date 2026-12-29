// The tab bar (ARCHITECTURE.md section 6). Hidden until the pointer nears the
// top of the window; the traffic lights show and hide with it. The bar's
// empty space drags the window.
import { keys } from "../platform/system";

export interface TabSummary {
  id: number;
  title: string;
}

/** Tall enough that the traffic lights sit on the tabs' center line. */
export const TAB_BAR_HEIGHT = 32;

export function TabBar(props: {
  tabs: TabSummary[];
  activeId: number;
  shown: boolean;
  onSelect(id: number): void;
  onClose(id: number): void;
  onNew(): void;
}) {
  return (
    <div
      data-tauri-drag-region
      role="tablist"
      aria-label="Open documents"
      aria-hidden={!props.shown}
      inert={!props.shown}
      style={{ height: TAB_BAR_HEIGHT }}
      className={`absolute inset-x-0 top-0 z-45 flex items-center gap-1 border-b border-ink/10 bg-paper pl-[84px] pr-2 font-sans text-[12px] transition-transform duration-200 ease-out ${
        props.shown ? "translate-y-0" : "-translate-y-full"
      }`}
    >
      {props.tabs.map((t) => {
        const active = t.id === props.activeId;
        return (
          <div
            key={t.id}
            role="tab"
            aria-selected={active}
            title={t.title}
            onMouseDown={(e) => {
              // Middle-click closes, as in browsers.
              if (e.button === 1) props.onClose(t.id);
            }}
            onClick={() => props.onSelect(t.id)}
            className={`group flex h-6 max-w-52 min-w-0 flex-1 cursor-default items-center gap-1 rounded-md pl-3 pr-1 ${
              active ? "bg-ink/10 text-ink" : "text-ink/60 hover:bg-ink/5"
            }`}
          >
            <span className="min-w-0 flex-1 truncate">{t.title}</span>
            <button
              type="button"
              aria-label={`Close ${t.title}`}
              onClick={(e) => {
                e.stopPropagation();
                props.onClose(t.id);
              }}
              className={`flex h-5 w-5 shrink-0 items-center justify-center rounded text-ink/50 hover:bg-ink/10 hover:text-ink ${
                active ? "" : "invisible group-hover:visible"
              }`}
            >
              <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden>
                <path d="M1 1l6 6M7 1L1 7" stroke="currentColor" strokeWidth="1.2" />
              </svg>
            </button>
          </div>
        );
      })}
      <button
        type="button"
        aria-label="New tab"
        title={keys("New Tab (⌘T)")}
        onClick={props.onNew}
        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-ink/50 hover:bg-ink/5 hover:text-ink"
      >
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
          <path d="M5 1v8M1 5h8" stroke="currentColor" strokeWidth="1.2" />
        </svg>
      </button>
    </div>
  );
}
