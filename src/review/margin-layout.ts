// Adapted from Textus (https://github.com/CatVinci-Studio/Textus), src/panels/ai/margin/margin-layout.ts (stackCards), commit e25b701.
// Copyright (c) 2026 CatVinci Studio and the Textus contributors. MIT License; see THIRD_PARTY_NOTICES.md.

/** Where the margin's cards stand: each level with its passage and stacked
 *  clear of the one above (ARCHITECTURE.md, section 9). */

export const STACK_GAP = 8;
/** A chip's height: the card's heading and one line of its text. Keep in
 *  step with `.review-card-chip` in review.css. */
export const CHIP_HEIGHT = 38;
/** The least room a cut card is given - its heading and a line; with less,
 *  it is a chip. */
const MIN_CUT = 96;
/** How far a run of cards may push one of its own below its passage
 *  before the whole run is cut to fit beside its passages. */
export const CROWDED_DRIFT = 132;
/** How far a run cut to fit may still push one below its passage before
 *  each paragraph's cards become one chip, "3 notes". */
export const GROUP_DRIFT = 220;
/** The margin's width; narrower windows show dots instead (section 9). */
export const MARGIN_WIDTH = 260;

export interface Placed {
  key: string;
  /** Where its passage is; the card's own top once stacked. */
  top: number;
  /** How far the cards above pushed it below its passage. */
  drift: number;
  /** The height it is cut to beside its passage, or null for the whole card. */
  cut: number | null;
  /** Cut to one line: a chip. */
  chip: boolean;
  /** The key of the run's first card when the run shows as one chip, all
   *  its cards at the group's place; else null. */
  group: string | null;
  /** The top-level block its passage is in: a group is a paragraph's. */
  block: number;
  /** Opened whole from a cut card or a group; the cards below make room. */
  open: boolean;
}

/** A card waiting to be stacked: its passage's top and its block. */
export const toPlace = (key: string, top: number, block: number): Placed => ({
  key,
  top,
  block,
  drift: 0,
  cut: null,
  chip: false,
  group: null,
  open: false,
});

/** Stacks the cards downward, each level with its passage or below the one
 *  above. A crowded run is cut to the room beside each passage, and where even
 *  chips drift too far, each paragraph's cards become one chip. */
export function stackCards(placed: Placed[], heightOf: (key: string) => number): void {
  placed.sort((a, b) => a.top - b.top);
  const want = placed.map((p) => p.top);
  const gap = STACK_GAP;
  const chip = CHIP_HEIGHT;
  const tight = 2;
  let floor = -Infinity;
  // One run from `start` of cards that push each other; `end` keeps the same
  // cards when cut, so a crowded paragraph doesn't end on one whole card.
  const lay = (start: number, end?: number) => {
    let below = floor;
    let i = start;
    do {
      const p = placed[i];
      p.top = Math.max(want[i], below);
      p.drift = p.top - want[i];
      const whole = heightOf(p.key);
      const next = end === undefined || i + 1 >= end ? Infinity : want[i + 1];
      const room = next - p.top - gap;
      const height = room >= whole ? whole : room < MIN_CUT ? chip : room;
      p.cut = height < whole ? height : null;
      p.chip = p.cut === chip;
      p.group = null;
      // A chip closes up to keep pace with passages set closer than a chip
      // and its gap, never tighter than the least air.
      const spare = next - p.top - chip;
      const after = p.chip && spare >= tight && spare < gap ? spare : gap;
      below = p.top + height + after;
      i++;
    } while (i < placed.length && (end === undefined ? want[i] < below : i < end));
    return { end: i, below };
  };
  let start = 0;
  while (start < placed.length) {
    let run = lay(start);
    const most = () => Math.max(...placed.slice(start, run.end).map((p) => p.drift));
    if (most() > CROWDED_DRIFT) run = lay(start, run.end);
    if (most() > GROUP_DRIFT) {
      let below = floor;
      for (let from = start; from < run.end; ) {
        let to = from + 1;
        while (to < run.end && placed[to].block === placed[from].block) to++;
        const top = Math.max(want[from], below);
        const key = to - from > 1 ? placed[from].key : null;
        for (let i = from; i < to; i++)
          Object.assign(placed[i], {
            top,
            drift: Math.max(0, top - want[i]),
            cut: chip,
            chip: true,
            group: key,
          });
        below = top + chip + gap;
        from = to;
      }
      run = { end: run.end, below };
    }
    floor = run.below;
    start = run.end;
  }
}

/** Opens a cut card, a chip or a group (`opened` is its key or the group's)
 *  whole where it stands, its cards one under another, and pushes the cards
 *  below down just far enough to stay clear. Runs after `stackCards`. */
export function openCard(placed: Placed[], opened: string, heightOf: (key: string) => number): void {
  let i = placed.findIndex((p) => p.key === opened || p.group === opened);
  if (i < 0) return;
  let below = placed[i].top;
  for (; i < placed.length && (placed[i].key === opened || placed[i].group === opened); i++) {
    const p = placed[i];
    Object.assign(p, { top: below, drift: p.drift + below - p.top, cut: null, chip: false, group: null, open: true });
    below += heightOf(p.key) + STACK_GAP;
  }
  // A group's cards share one place and move together; from the first card
  // that needn't move, the stack below is already clear.
  while (i < placed.length && placed[i].top < below) {
    const first = placed[i];
    const top = below;
    const height = first.chip ? CHIP_HEIGHT : (first.cut ?? heightOf(first.key));
    do {
      placed[i].drift += top - placed[i].top;
      placed[i].top = top;
      i++;
    } while (i < placed.length && first.group !== null && placed[i].group === first.group);
    below = top + height + STACK_GAP;
  }
}
