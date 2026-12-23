import { PluginKey } from "prosemirror-state";
import { Decoration, type DecorationSet } from "prosemirror-view";
import type { Modes, SyntaxPart } from "./modes";
import { paragraphCheckPlugin } from "./style-check";

/**
 * Syntax Highlight (ARCHITECTURE.md §4): colors parts of speech and marks
 * words a paragraph repeats, from Apple's on-device tagger in Rust. Every
 * tagged word gets its classes; the editor's `data-syntax` attribute says
 * which of them CSS shows, so changing the choice checks nothing again.
 * Words the writer edits lose their color until typing pauses.
 */

/** One word, with offsets in Unicode scalar values into the text sent. */
export interface SyntaxWord {
  start: number;
  end: number;
  part: "adjective" | "noun" | "adverb" | "verb" | "conjunction" | null;
  repeated: boolean;
}

export type HighlightSyntax = (text: string) => Promise<SyntaxWord[]>;

export const SYNTAX_PARTS: SyntaxPart[] = ["adjectives", "nouns", "adverbs", "verbs", "conjunctions", "repetition"];

const syntaxKey = new PluginKey<DecorationSet>("syntax-highlight");

function decorate(words: SyntaxWord[], pos: number[]): Decoration[] {
  return words
    .filter((w) => w.start < w.end && w.end < pos.length)
    .map((w) => {
      const classes = [w.part && `syntax-${w.part}`, w.repeated && "syntax-repeat"].filter(Boolean).join(" ");
      return Decoration.inline(pos[w.start], pos[w.end], { class: classes });
    });
}

export function syntaxHighlightPlugin(modes: () => Modes, highlight: HighlightSyntax) {
  return paragraphCheckPlugin({
    key: syntaxKey,
    on: () => modes().syntax,
    check: highlight,
    decorate,
    keepWhileTyping: true,
    attributes: (): Record<string, string> => (modes().syntax ? { "data-syntax": modes().syntaxParts.join(" ") } : {}),
  });
}
