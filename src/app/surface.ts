// What the window needs from the thing the writer types into. A plain
// textarea stands in until the ProseMirror editor (src/editor/, built on
// EditorHandle) is mounted here; the window only talks to this interface.

export interface Surface {
  /** Replaces the whole text, as when a file loads or reloads. */
  setText(text: string, caret: number): void;
  /** The file contents a save would write. */
  text(): string;
  caret(): number;
  selectedText(): string;
  focus(): void;
  destroy(): void;
}

export interface SurfaceEvents {
  onChange(text: string): void;
  onSelection(): void;
}

export class PlainTextSurface implements Surface {
  private el: HTMLTextAreaElement;

  constructor(parent: HTMLElement, events: SurfaceEvents) {
    const el = document.createElement("textarea");
    el.setAttribute("aria-label", "Document");
    el.spellcheck = true;
    el.className =
      "block w-full resize-none overflow-hidden border-0 bg-transparent p-0 text-ink outline-none placeholder:text-ink-faint";
    el.style.font = "inherit";
    el.style.lineHeight = "inherit";
    el.placeholder = "Start writing.";
    el.addEventListener("input", () => {
      this.grow();
      events.onChange(el.value);
    });
    document.addEventListener("selectionchange", events.onSelection);
    this.cleanup = () => document.removeEventListener("selectionchange", events.onSelection);
    parent.appendChild(el);
    this.el = el;
    new ResizeObserver(() => this.grow()).observe(parent);
  }

  private cleanup: () => void;

  private grow() {
    this.el.style.height = "auto";
    this.el.style.height = `${this.el.scrollHeight}px`;
  }

  setText(text: string, caret: number) {
    this.el.value = text;
    const at = Math.min(caret, text.length);
    this.el.setSelectionRange(at, at);
    this.grow();
  }

  text() {
    return this.el.value;
  }

  caret() {
    return this.el.selectionStart;
  }

  selectedText() {
    return this.el.value.slice(this.el.selectionStart, this.el.selectionEnd);
  }

  focus() {
    this.el.focus();
  }

  destroy() {
    this.cleanup();
    this.el.remove();
  }
}
