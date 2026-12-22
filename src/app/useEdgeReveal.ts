// Chrome that stays hidden until the pointer comes near a window edge
// (ARCHITECTURE.md section 6): the tab bar at the top, the library sidebar
// on the left, and the formatting bar at the bottom. Nothing reveals while
// the writer types.

import { useCallback, useEffect, useRef, useState } from "react";

export interface EdgeRevealOptions {
  /** Whether the pointer is in the reveal zone. `shown` lets the zone grow to cover the revealed panel. */
  near(e: MouseEvent, shown: boolean): boolean;
  /** How long the pointer must stay in the zone before the panel shows. */
  dwellMs?: number;
  /** How long after the pointer leaves the panel hides. */
  hideMs?: number;
  /** While true nothing reveals, and a shown panel hides (the writer is typing). */
  blocked: boolean;
  /** While true a shown panel stays (a field in it has focus, say). */
  hold?: boolean;
}

/** Returns whether the panel is shown, and `flash(ms)` to show it briefly. */
export function useEdgeReveal(opts: EdgeRevealOptions): [boolean, (ms?: number) => void] {
  const [shown, setShown] = useState(false);
  const o = useRef(opts);
  o.current = opts;
  const state = useRef({ shown: false, inZone: false });
  const dwell = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hide = useRef<ReturnType<typeof setTimeout> | null>(null);

  const set = useCallback((v: boolean) => {
    state.current.shown = v;
    setShown(v);
  }, []);
  const clear = (t: typeof dwell) => {
    if (t.current) clearTimeout(t.current);
    t.current = null;
  };
  const scheduleHide = useCallback(
    (ms: number) => {
      clear(hide);
      hide.current = setTimeout(() => {
        hide.current = null;
        if (!state.current.inZone && !o.current.hold) set(false);
      }, ms);
    },
    [set],
  );

  useEffect(() => {
    const move = (e: MouseEvent) => {
      const inZone = o.current.near(e, state.current.shown);
      state.current.inZone = inZone;
      if (inZone) {
        clear(hide);
        if (!state.current.shown && !o.current.blocked && !dwell.current) {
          dwell.current = setTimeout(() => {
            dwell.current = null;
            if (state.current.inZone && !o.current.blocked) set(true);
          }, o.current.dwellMs ?? 0);
        }
      } else {
        clear(dwell);
        if (state.current.shown && !hide.current) scheduleHide(o.current.hideMs ?? 1000);
      }
    };
    const leave = () => {
      state.current.inZone = false;
      clear(dwell);
      if (state.current.shown) scheduleHide(o.current.hideMs ?? 1000);
    };
    window.addEventListener("mousemove", move);
    document.documentElement.addEventListener("mouseleave", leave);
    return () => {
      window.removeEventListener("mousemove", move);
      document.documentElement.removeEventListener("mouseleave", leave);
      clear(dwell);
      clear(hide);
    };
  }, [scheduleHide, set]);

  // Typing hides the panel unless something in it holds it open.
  useEffect(() => {
    if (opts.blocked && !opts.hold && state.current.shown) set(false);
  }, [opts.blocked, opts.hold, set]);

  // When the hold ends with the pointer elsewhere, hide as if it had just left.
  useEffect(() => {
    if (!opts.hold && state.current.shown && !state.current.inZone) scheduleHide(opts.hideMs ?? 1000);
  }, [opts.hold, opts.hideMs, scheduleHide]);

  const flash = useCallback(
    (ms = 1200) => {
      set(true);
      scheduleHide(ms);
    },
    [set, scheduleHide],
  );
  return [shown, flash];
}
