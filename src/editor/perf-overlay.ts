/**
 * The performance overlay (⌘⌥⇧P, ARCHITECTURE.md §17): how long each
 * keystroke takes from the key event to the updated view, so the 8 ms
 * budget can be checked by hand. Measuring costs two clock reads per
 * keystroke; the overlay draws only while it is shown.
 */

const KEEP = 500;

export class KeystrokeTimer {
  private samples: number[] = [];
  private started: number | null = null;
  private dom: HTMLElement | null = null;
  private frame = 0;

  /** A key or text input arrived. */
  start() {
    this.started ??= performance.now();
  }

  /** The view finished applying a change; records it if a keystroke caused it. */
  finish() {
    if (this.started === null) return;
    this.samples.push(performance.now() - this.started);
    if (this.samples.length > KEEP) this.samples.shift();
    this.started = null;
    if (this.dom && !this.frame) this.frame = requestAnimationFrame(() => this.draw());
  }

  /** A key that changed nothing (an arrow key) ends without a sample. */
  cancel() {
    this.started = null;
  }

  stats() {
    const sorted = [...this.samples].sort((a, b) => a - b);
    const at = (q: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] : 0);
    return { count: sorted.length, last: this.samples.at(-1) ?? 0, p50: at(0.5), p95: at(0.95), max: sorted.at(-1) ?? 0 };
  }

  toggle() {
    if (this.dom) {
      this.dom.remove();
      this.dom = null;
      return;
    }
    const dom = document.createElement("div");
    dom.className = "perf-overlay";
    dom.setAttribute("role", "status");
    dom.setAttribute("aria-label", "Keystroke timings");
    document.body.append(dom);
    this.dom = dom;
    this.draw();
  }

  private draw() {
    this.frame = 0;
    if (!this.dom) return;
    const s = this.stats();
    const ms = (n: number) => `${n.toFixed(1)} ms`;
    const over = s.p95 > 8 ? " over" : "";
    this.dom.innerHTML = "";
    const rows: [string, string, string?][] = [
      ["Keystrokes", String(s.count)],
      ["Last", ms(s.last)],
      ["Median", ms(s.p50)],
      ["95th", ms(s.p95), over],
      ["Max", ms(s.max)],
    ];
    for (const [label, value, cls] of rows) {
      const row = document.createElement("div");
      row.className = `perf-row${cls ?? ""}`;
      row.append(Object.assign(document.createElement("span"), { textContent: label }));
      row.append(Object.assign(document.createElement("span"), { textContent: value }));
      this.dom.append(row);
    }
  }

  destroy() {
    cancelAnimationFrame(this.frame);
    this.dom?.remove();
  }
}
