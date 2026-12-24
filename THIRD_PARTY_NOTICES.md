# Third-party notices

Still is licensed under Apache-2.0 (see `LICENSE`). This file lists material in this repository that comes from other projects, with its license.

## Textus

Source: https://github.com/CatVinci-Studio/Textus, commit `e25b70172b3e4f505bfa365cd4b18b58ac23a163`.

Each file adapted from Textus starts with a header naming its original path. Adapted files:

- `src/editor/blocks.ts` from `src/editor/markdown/doc-blocks.ts`
- `src/editor/fixtures/block-ids.json` (first eight cases) from `src/editor/markdown/block-cases.json`
- `src/editor/source-preserving.ts` from `src/editor/markdown/source-preserving.ts`
- `src/editor/focus-plugin.ts` from `src/editor/modes/zen-focus-plugin.ts`
- `src/editor/typewriter-plugin.ts` from `src/editor/modes/typewriter-plugin.ts`
- `src-tauri/crates/writer-rules/src/{lib,registry,text,detect,shared,en}.rs` from `src-tauri/crates/ai/src/rules/{mod,registry,text,detect,shared,en,en/style}.rs`
- `src-tauri/crates/writer-rules/data/en-plain-words.csv` (public domain, plainlanguage.gov) from `src-tauri/crates/ai/src/rules/data/en-plain-words.csv`
- `src/editor/fixtures/roundtrip/` (most fixtures) from `src/shell/document-view/save-roundtrip-snippets.ts`
- `src/review/change-kind.ts` from `src/panels/ai/revision/change-kind.ts` and `src/platform/utils/lcs.ts`
- `src/review/learning.ts` from `src/panels/ai/revision/revision-learning.ts`
- `src/review/margin-layout.ts` from `src/panels/ai/margin/margin-layout.ts`
- `src/review/notes-plugin.ts` from `src/panels/ai/margin/review-notes-plugin.ts` and `src/panels/ai/revision/pending-mapping.ts`
- `src/review/own-notes.ts` from `src/editor/notes/own-notes.ts` and `src/editor/text-positions.ts`
- `src/review/proposals-plugin.ts` from `src/panels/ai/revision/pending-mapping.ts`
- `src/review/sentence-diff.ts` from `src/panels/ai/revision/sentence-diff.ts` and `src/platform/utils/lcs.ts`
- `src-tauri/crates/writer-ai/src/blocks.rs` from `src-tauri/crates/ai/src/doc_blocks.rs`
- `src-tauri/crates/writer-ai/src/anchors.rs` from `src-tauri/crates/ai/src/doc_blocks.rs` (`check_target`)
- `src-tauri/crates/writer-ai/src/sentences.rs` from `src-tauri/crates/ai/src/doc_blocks/sentences.rs`
- `src-tauri/crates/writer-ai/src/grounding.rs` from `src-tauri/crates/ai/src/paper/grounding.rs`
- `src-tauri/crates/writer-ai/src/memory.rs` from `src-tauri/crates/ai/src/memory.rs` and `memory/select.rs`
- `src-tauri/crates/writer-ai/src/web.rs` from `src-tauri/crates/ai/src/web/{search,fetch,scholar,sources}.rs`
- `src-tauri/crates/writer-ai/src/research.rs` from `src-tauri/crates/ai/src/paper/{research,helper,notes,delegate,budget}.rs` and `paper/prompts/research.md`

The name "Textus" and its logo are trademarks of CatVinci Studio and are not used by Still.

```
MIT License

Copyright (c) 2026 CatVinci Studio and the Textus contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## IBM Plex

Files: `src/styles/fonts/IBMPlex*.woff2`. Source: https://github.com/IBM/plex (Mono 2.5.0, Sans 1.3.6, Serif 2.0.0). Licensed under the SIL Open Font License 1.1; the full license is in `src/styles/fonts/OFL.txt`.

The sign-in page `src-tauri/crates/writer-ai/src/signin.html` inlines a subset of IBM Plex Sans Regular (Latin letters only) and draws the words "Connected" and "Not yet" as SVG paths built from the glyphs of EMS Allure, a single-stroke font by Sheldon B. Michaels derived from Allura by Rob Leuschke (TypeSETit). Source: https://gitlab.com/inkscape/extensions/-/blob/master/svg_fonts/EMSAllure.svg. Both are licensed under the SIL Open Font License 1.1, the same license as `src/styles/fonts/OFL.txt`.
