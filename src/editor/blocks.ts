// Adapted from Textus (https://github.com/CatVinci-Studio/Textus), src/editor/markdown/doc-blocks.ts, commit e25b701.
// Copyright (c) 2026 CatVinci Studio and the Textus contributors. MIT License; see THIRD_PARTY_NOTICES.md.

/**
 * Block ids: each top-level block is named by a hash of its Markdown, so a
 * stale id names nothing rather than the wrong block. The Rust side
 * (writer-ai) computes the same ids; both read fixtures/block-ids.json.
 */

/** FNV-1a (32-bit) over the text's UTF-8 bytes, as four base-36 digits,
 *  least significant first. */
export function hashId(text: string): string {
  let h = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(text)) {
    h ^= byte;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  let out = "";
  for (let i = 0; i < 4; i++) {
    out += (h % 36).toString(36);
    h = Math.floor(h / 36);
  }
  return out;
}

/** Each block's id, in order: its hash, then `-2`, `-3`… where the same hash
 *  came before. */
export function blockIds(markdowns: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return markdowns.map((markdown) => {
    const base = hashId(markdown);
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base}-${n}`;
  });
}
