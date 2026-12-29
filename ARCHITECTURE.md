# Still architecture

Still is a writing app for macOS, with a Linux build, for people who write in plain Markdown files, with AI as an optional researcher, editor and sparring partner. This document is the plan for building it: what it does, how it is built, what it takes from Textus and Nanocode, which dependencies it uses, and the order to build it in. Nothing has been built yet; Greg confirms this plan before the build starts.

The plan puts the writing experience first. Phases 1 to 3 build an editor that is good to use with AI turned off, and they ship nothing AI-related. Phases 4 to 8 add AI on top, behind a provider setup that is off by default. The sections below are meant to be specific enough to build the whole app from; the questions still open for Greg are listed at the end.

Contents:

1. Decisions at a glance
2. Product shape
3. System overview
4. The editor
5. Documents, library and files
6. The desktop shell, on macOS and Linux
7. The AI subsystem
8. Ambient review
9. Margin feedback
10. Research and fact-checking
11. Writing memory and preference learning
12. Proposed edits
13. Providers, keys and Nanocode
14. What Still takes from Textus
15. Dependencies
16. Licensing and attribution
17. Quality, testing and performance
18. Roadmap
19. Risks and open questions
20. Practice

## 1. Decisions at a glance

| Question | Decision | Why |
|---|---|---|
| Platform | macOS 13 or later, Apple Silicon and Intel; and Linux on x86_64 with WebKitGTK 4.1 | macOS was Greg's brief, and it stays the reference: Still uses WKWebView and the macOS menu bar without cross-platform layers. Greg then asked for a Linux build. Each Mac-only piece has a Linux answer or a Linux gap, listed in section 6. |
| What a document is | One plain `.md` file | Any tool can read it, Git can diff it, iCloud Drive can sync it, and export as Markdown is the file itself. Section 5 explains why a bundle or library folder per document loses. |
| What a library is | One folder Still owns, `~/Still` by default, holding `.md` files and subfolders | Still works only inside its own folder instead of across the writer's filesystem, as Obsidian does with a vault. Files from elsewhere are imported as copies. |
| Editor engine | ProseMirror, used directly, without Milkdown or Tiptap | Formatting styled as you type needs a structured editor. ProseMirror is the engine underneath both alternatives, and using it directly keeps the dependency list to ProseMirror's own packages. |
| Markdown on disk | Parsed with markdown-it through `prosemirror-markdown`; saved so that untouched blocks keep their exact original bytes | Opening and saving a file must never reformat what the writer didn't touch. |
| Where AI output lives | In the app's data folder, never in the document or the library folder | Margin feedback must not pollute the working copy. |
| AI default | Off. It stays off until the writer adds a provider and turns on the reviewers they want | Greg's brief, and no reason to do otherwise. |
| Agent harness | Nanocode 1.0.0 from crates.io, pinned exactly and unmodified | Greg's brief: use Nanocode, never fork it. Section 13 lists what stock Nanocode can't do and the workaround for each. |
| Interface extensibility | Versioned workspaces and declarative widgets (section 21), not executable plugins | The writer or a model can compose the interface without gaining filesystem, network or editing privileges. Reviewers remain built in; their Markdown prompts compile into the app. |
| License | Apache-2.0 for Still; files adapted from Textus keep Textus's MIT notice | Greg's decision. |
| Fonts | IBM Plex Mono, Sans and Serif, bundled under the SIL Open Font License | iA's license forbids bundling the iA Writer fonts in another editor and points to IBM Plex instead. |

Still follows iA Writer's principles (one column of text, chrome that steps back while typing, files you own) but does not copy its trade dress. iA's font guidelines ask other products not to imitate iA Writer, so the colors, icons, layout details and name should be Still's own.

## 2. Product shape

### What the writer sees

The built-in **Still** workspace is the default. View › Customize Still… changes the presentation without touching any document (section 21). The edge positions, visibility and timing described here are the defaults.

A window holds one or more documents as tabs. What shows is a single column of text, about 64 characters wide, centred, in IBM Plex Mono by default. There is no toolbar and, on the Mac, no visible title bar: the tab bar and the macOS traffic lights stay hidden until the pointer comes within about 40 px of the top of the window, then slide in together, and hide again about a second after the pointer leaves. Switching tabs from the keyboard shows the bar briefly so the writer can see where they are. Still's own chrome (the status line, the margin's controls) fades out while the writer types; moving the pointer or pausing brings it back, and nothing that reveals on hover appears while the writer is typing.

Formatting appears as it is typed. Typing `## ` at the start of a line turns the line into a heading; typing `**word**` makes the word bold; `- ` starts a list; `> ` starts a quote. The Markdown markers disappear once they take effect. Headings show a faint `#` hanging in the left margin so the writer can still see the level, as iA Writer does. Tables show as tables, and footnotes as a small raised label in the text with the note itself at the end of the document. Writing raw Markdown is not a goal, but anything typed as Markdown works and anything in the file survives a save.

Four panels are hidden by default:

- **The library sidebar** on the left lists the library's folders and documents, newest first, with a search field. A **Library** heading above the tree has a New Folder button; clicking the heading sends new documents to the library's top level, as clicking a folder sends them into that folder. It slides in over the text, without moving the column, when the pointer rests within about 12 px of the window's left edge for 150 ms (so crossing the edge on the way to the Dock doesn't open it), and slides away a second after the pointer leaves, unless its search field has focus or a move is in progress. ⌘⇧L (View › Library) pins it open beside the text, or unpins it; the menu's checkmark shows the pinned state.
- **The formatting bar** at the bottom slides up when the pointer nears the bottom edge, with buttons for the Format menu's commands. Its table button inserts a table, or, with the caret in one, opens a small menu of the table's row and column commands.
- **The outline** (View › Outline, ⌥⌘O) lists the document's headings in a narrow column left of the text, indented by level, with the section holding the caret marked. Clicking a heading puts the caret at its start and scrolls it to the top of the window. It stays off until the writer turns it on, takes its own room beside the text instead of covering it, and fades while the writer types.
- **The margin** on the right shows AI feedback cards when AI is on and there is feedback. It doesn't appear otherwise.

**Find** (Edit › Find, ⌘F) opens a small panel in the window's top-right corner that searches the open document as the writer types, highlighting every match; ⌘G and ⇧⌘G step through them, and Escape closes it, leaving the match selected. ⌥⌘F adds a replace field with Replace and All; Replace All is one undo step. Matching ignores case unless the panel's Aa toggle is on, finds text inside words unless its Whole Word toggle is on, and always treats straight and curly quotes alike. Both toggles are saved in settings, so every tab and the next launch share them. A selection on one line becomes the query when ⌘F opens the panel. The panel fades like the rest of the chrome while the writer types in the document. ⌘E is Code here, not the Mac's usual Use Selection for Find.

A status line at the bottom shows words, characters and reading time, and fades while typing. With nothing selected it counts the whole document; with a selection it counts the selection. While Syntax Highlight is on it also shows a readability score, such as "Readability 64, plain English" (section 4).

### Writing modes

- **Focus mode** (⌘⇧F, on by default) dims everything except the current sentence or the current paragraph, the writer's choice in View.
- **Typewriter mode** (⌘⇧T, on by default) keeps the caret line at a fixed height, about 40% down the window.

Focus and typewriter mode are saved settings (`writing.focus`, `writing.typewriter`), so they apply to every tab and window and outlast a restart. The View menu, its shortcuts and Settings › Writing turn each one off and on. A Practice exercise card sits above the page's scroll area, so it stays in view while typewriter mode scrolls, and typewriter mode measures the caret's height within that shorter area.
- **Syntax Highlight** (⌘⇧H, off by default) colors parts of speech and marks repeated words, and adds a readability score to the status line (section 4).
- **Cursor shape** is a line (the default) or an underscore under the next character, set in Settings › Writing. The webview caret can only be a line, so the underscore is drawn by `cursor-plugin.ts` in an overlay outside the editable text.
- **An empty page** shows a faint "Start writing…" (`placeholder-plugin.ts`), a widget beside the text that is never saved. The first time a loaded page is empty it types itself out over about two seconds with a soft cursor of the writer's shape, which blinks twice and fades; afterwards, and with Reduce Motion, it just shows. It goes at the first keystroke.
- **Light and dark** follow the system unless set in Settings.
- **Text size** changes with ⌘+ and ⌘−; **line width** has three settings (narrow, medium, wide).

### What Still does not do

No accounts, sync service, collaboration, plugin system, export formats beyond the Markdown file itself, Windows build, or hosted AI. Print to PDF comes free from the system's print dialog (⌘P), which prints the styled document.

## 3. System overview

Still has three parts with one-way dependencies between them. The editor knows nothing about AI. The AI subsystem knows nothing about the UI. The app shell connects them.

```
┌─────────────────────────── WKWebView (React + TypeScript) ───────────────────────────┐
│                                                                                       │
│  src/editor/   ProseMirror editor: schema, Markdown in and out, writing modes.        │
│                Imports nothing from the other folders. Exposes EditorHandle.          │
│                                                                                       │
│  src/review/   Margin cards, proposals, the ambient trigger. Uses EditorHandle only.  │
│                                                                                       │
│  src/app/      Window chrome, library sidebar, settings, menus. Wires the two above   │
│                to the backend through src/platform/ (typed `invoke` wrappers).        │
└───────────────────────────────────────────┬───────────────────────────────────────────┘
                                            │ Tauri commands and events (JSON)
┌───────────────────────────────────────────┴───────────────────────────────────────────┐
│ src-tauri/ (Rust, the `writer` app crate)                                             │
│   files, library, watching, settings, secrets, menus, window management               │
│   commands/ai.rs: thin wrappers that forward to writer-ai                             │
│                                                                                       │
│ src-tauri/crates/writer-ai/   No Tauri, no UI. Reviewers, scheduler, tools, memory,   │
│                               preferences, anchoring, grounding, Nanocode embedding.  │
│ src-tauri/crates/writer-rules/  Style checks (from Textus) and Syntax Highlight.      │
└───────────────────────────────────────────────────────────────────────────────────────┘
```

Typing never waits on Rust. Keystrokes are handled entirely inside ProseMirror in the webview. The frontend calls the backend only to save (debounced), to load, and to hand finished paragraphs to the AI scheduler, and none of those calls block input. All AI work runs on its own thread in Rust (section 13), so a slow or stuck model can't touch the UI.

### Repository layout

```
ARCHITECTURE.md  LICENSE  NOTICE  THIRD_PARTY_NOTICES.md  README.md
package.json  package-lock.json  tsconfig.json  vite.config.ts  index.html
src/
  main.tsx
  app/          App.tsx, Window.tsx, Sidebar.tsx, Settings/, StatusLine.tsx, menu-actions.ts
  editor/       schema.ts, markdown.ts, source-preserving.ts, input-rules.ts, keymap.ts,
                focus-plugin.ts, typewriter-plugin.ts, heading-marker-plugin.ts,
                link-popover.ts, images.ts, tables.ts, footnotes.ts, stats.ts, blocks.ts,
                editor-handle.ts,
                editor.css, fixtures/ (round-trip corpus)
  review/       ambient-trigger.ts, notes-plugin.ts, margin-layout.ts, Margin.tsx,
                NoteCard.tsx, proposals-plugin.ts, ProposalBar.tsx, learning.ts,
                change-kind.ts
  platform/     commands.ts (typed invoke), events.ts
  styles/       tailwind.css, fonts/ (IBM Plex woff2 + OFL.txt)
src-tauri/
  Cargo.toml  Cargo.lock  rust-toolchain.toml  tauri.conf.json  capabilities/default.json
  src/          main.rs, lib.rs, commands/{files,library,settings,ai}.rs, library.rs,
                files.rs, watch.rs, settings.rs, menu.rs, trash.rs, windows.rs,
                single_instance.rs (Linux)
  linux/        still.desktop (the .desktop template)
  tauri.linux.conf.json (merged over tauri.conf.json on Linux)
  crates/
    writer-ai/    src/{lib,scheduler,reviewers,prefilter,anchors,blocks,sentences,
                  feedback_store,memory,preferences,grounding,web,providers,harness,
                  local_chat}.rs, prompts/*.md
    writer-rules/ src/{lib,registry,text,detect,stats,en,shared}.rs, data/en-plain-words.csv
```

The AI code lives in its own crate so it can't import Tauri or UI code by accident, and so its tests run without a window.

## 4. The editor

The editor is ProseMirror used directly. It is mounted once into a `div` owned by a React component and is never re-rendered by React; React only shows the chrome around it. This keeps every keystroke inside ProseMirror's own update cycle.

### Why ProseMirror, and why without Milkdown

Showing formatting as it is typed needs a document model, not a plain text area: a heading has to be a heading, a list has to behave like a list when Enter is pressed, and AI comments need positions that move with the text. ProseMirror provides that model, transactions, position mapping, decorations, undo and IME handling, which are the hard parts of an editor.

Textus builds on Milkdown, a framework over ProseMirror. Still does not, for two reasons. Milkdown adds a plugin container, a context system and the whole remark and micromark toolchain (about 40 packages in Textus), which Still doesn't need. And Textus's own research shows its reusable editor ideas are plain ProseMirror once Milkdown's wrappers are removed.

### Schema

Defined in `src/editor/schema.ts`, starting from `prosemirror-markdown`'s schema and changing it as follows.

| Node or mark | Markdown | Notes |
|---|---|---|
| `doc` | | Holds blocks. |
| `paragraph` | text | |
| `heading` (attr `level` 1–6) | `#` to `######` | ATX only on output; a setext heading that is untouched keeps its original form through source preservation. |
| `blockquote` | `> ` | |
| `bullet_list`, `ordered_list`, `list_item` (attrs `bullet`, `tight`, `order`) | `-`, `*`, `+`, `1.` | `bullet` remembers the marker the file used. |
| `task_item` attr on `list_item` (`checked`: null, true or false) | `- [ ]`, `- [x]` | markdown-it has no task lists, so `markdown.ts` detects the `[ ] ` prefix after parsing. A checkbox widget toggles it. |
| `code_block` (attr `info`) | fenced or indented | Monospace, no syntax coloring. |
| `horizontal_rule` | `---` | |
| `image` (attrs `src`, `alt`, `title`) | `![alt](src)` | Rendered from the file's folder through Tauri's asset protocol. |
| `hard_break` | two spaces or `\` at line end | |
| `table`, `table_row`, `table_cell` (attrs `header`, `align`) | GFM tables | The first row is the header. Each cell holds one line of text with marks, images and footnote references, and remembers its column's alignment (`:--`, `:-:`, `--:`). Rows with too few cells get empty ones; cells past the header's count are dropped, as GFM does. |
| `footnote_ref` (attr `label`) | `[^label]` | An inline atom drawn as its label in superscript. Any `[^label]` becomes one, with or without a note, so a missing note shows. |
| `footnote_def` (attr `label`) | `[^label]: text`, with lines that continue its paragraph | The note: smaller text with its label hanging in the left margin; the first of a run of notes sits under a short rule. |
| `source_block` (attr `text`) | anything else at block level | Front matter, HTML blocks, link definitions, footnotes of more than one paragraph and maths blocks. Shown as an editable monospace block with a faint label ("Front matter", "Footnote"). Its text is written back exactly. |
| marks `strong`, `em`, `strike`, `code`, `link` (attrs `href`, `title`) | `**`, `*`, `~~`, `` ` ``, `[text](url)` | `em` and `strong` remember the delimiter the file used (`*` or `_`). |

`source_block` is the main design choice here. Rendering every Markdown construct properly is a large amount of work that adds little to writing prose. Instead, anything the editor doesn't render is shown honestly as source, kept byte for byte, and still editable. Tables and footnotes were the first constructs to graduate from it, because writers compare Still with Typora, Ulysses and Obsidian, which render both. A table is real structure the writer edits cell by cell; Still doesn't use `prosemirror-tables`, whose merged cells, cell selection and column resizing GFM tables can't express, and has no table toolbar: the Format menu and the formatting bar carry the few commands.

Inline constructs the schema doesn't model, such as inline maths and inline HTML, stay as literal text. The serializer is configured not to escape them (section 17 covers the round-trip tests that guard this). A `[^label]` typed as plain text (after Backspace undid its input rule) is escaped as `\[^label\]`, so it stays text when the file reopens.

### Markdown in and out

`src/editor/markdown.ts` builds a `MarkdownParser` from `prosemirror-markdown` over a `markdown-it` instance in CommonMark mode with tables and strikethrough on, linkify off, and HTML on (so HTML blocks are recognized and turned into `source_block`). Front matter (a `---` block on the first line) is cut off before parsing and becomes a leading `source_block`. markdown-it has no footnotes, and `markdown-it-footnote` would move notes to the end of the token stream, so `markdown.ts` adds two small rules: a block rule for `[^label]:` notes, ahead of link definitions, and an inline rule for `[^label]` references.

The `MarkdownSerializer` writes Still's house style for blocks the writer edited: ATX headings, the list marker and emphasis delimiter the node remembers, fenced code blocks with backticks, tables with a leading and trailing pipe and every column padded to its widest cell (by its alignment, `|` escaped as `\|`), footnotes one per line with continuation lines indented four spaces, and one blank line between other blocks.

### Saving without reformatting

A Markdown file has many spellings of the same document, and a serializer always writes one of them. Without care, opening a file and typing one word would rewrite every list marker and emphasis in it. Still adapts Textus's source-preserving save (`markdown/source-preserving.ts`) to avoid this:

1. On load, markdown-it's block tokens carry their line range (`token.map`). For each top-level node the parser builds, `source-preserving.ts` records its original text and the whitespace before it, in a `WeakMap` keyed by the node object.
2. ProseMirror reuses unchanged node objects across transactions, so after any number of edits an untouched top-level block is still the same object.
3. On save, each top-level node found in the map writes its original text and spacing; every other node is serialized.
4. The original file's line endings and trailing newline are kept.

A file opened and saved without changes is therefore byte-identical, and an edited file differs only in the blocks the writer changed. A list is one top-level block, so editing one item rewrites that list in house style; this is an accepted cost. The same goes for a table: editing one cell rewrites the table, padded, which is also how a hand-aligned table stays aligned.

### Input rules and keys

`src/editor/input-rules.ts` turns typed Markdown into structure: `#`–`######` plus space, `> `, `- ` / `* ` / `+ `, `1. `, `- [ ] `, ```` ``` ```` plus Enter, `---` plus Enter, a line that is only `| a | b |` plus Enter (a table with those headers), `[^label]` (a footnote reference) and `[^label]: ` at the start of a paragraph (its note), and the inline pairs `**…**`, `*…*`, `_…_`, `~~…~~` and `` `…` ``. It also applies smart quotes and dashes, which Settings can turn off. Backspace right after a rule fires undoes it (`undoInputRule`), so a writer who wanted the literal characters gets them.

| Keys | Action |
|---|---|
| ⌘B, ⌘I, ⌘⇧X, ⌘E | Bold, italic, strikethrough, inline code |
| ⌘K | Add or edit a link (a small popover under the text) |
| ⌘1 to ⌘6, ⌘0 | Heading level, back to paragraph |
| ⌘⇧8, ⌘⇧7, ⌘⇧9 | Bullet list, numbered list, task list |
| ⌘⇧. | Quote |
| ⌥⌘T | Insert a table: three columns, a header and one row, in place of an empty paragraph or after the caret's block |
| ⌥⌘N | Insert a footnote: a reference after the selection, the next free number as its label, its note after the last note or at the end, and the caret in the note |
| Tab, ⇧Tab in a table | Next and previous cell; Tab in the last cell adds a row |
| Enter in a table | The cell below; on the last row a new row, or, on an empty last row, out of the table into a paragraph |
| Enter in a footnote | Back to the text, just after the note's reference |
| Tab, ⇧Tab in a list | Indent, outdent |
| ⌘Z, ⌘⇧Z | Undo, redo (`prosemirror-history`, grouped by 500 ms pauses) |
| ⌘⇧F, ⌘⇧T | Focus mode, typewriter mode |
| ⌥⌘O | Show or hide the outline |
| ⌘⇧P | Open or close Practice (section 20) |
| ⌘⇧H | Syntax Highlight |
| ⌘T, ⌘W | New tab, close tab (section 6) |
| ⌃1 to ⌃8, ⌃9, ⌃Tab, ⌃⇧Tab | Tab 1 to 8, last tab, next and previous tab (section 6) |
| ⌘-click on a link | Open it in the default browser |

On Linux ⌘ is Ctrl and ⌥ is Alt, as in the menus' `CmdOrCtrl` shortcuts, and the tabs take Alt+1 to Alt+9 instead of ⌃1 to ⌃9 (section 6).

### Plugins inside the editor

All are small ProseMirror plugins in `src/editor/`:

- `focus-plugin.ts`: one node or inline decoration marking the current paragraph or sentence; CSS dims the rest. Adapted from Textus's `zen-focus-plugin.ts` (40 lines), extended to sentences using `Intl.Segmenter`, which WKWebView has built in.
- `typewriter-plugin.ts`: keeps the caret line at a fixed height on every change and resize, skips during IME composition and right after a pointer click. Adapted from Textus's `typewriter-plugin.ts` (98 lines).
- `heading-marker-plugin.ts`: a widget decoration that draws the faint `#` marks in the left margin.
- `link-popover.ts`: shows a link's URL under it while the caret is inside, with Edit and Open.
- `images.ts`: resolves relative `src` against the document's folder. Pasting or dropping an image file copies it into an `images/` folder next to the document and inserts a relative link. This is the only time Still writes a file the writer didn't ask for, and it is the same thing iA Writer does.
- `tables.ts`: the table commands above, and the Format menu's Table submenu (Add Row, Add Column, Delete Row, Delete Column, Delete Table). Structural changes rebuild the table in one step, so each is one undo step. The arrow keys leave a table that starts or ends the document by making a paragraph there, since there is no gap cursor.
- `footnotes.ts`: Insert Footnote, the footnote input rules, Enter in a note, and clicking a reference, which puts the caret at the end of its note. Labels are kept as the file has them; Still doesn't renumber notes.
- `stats.ts`: word, character and reading-time counts, computed on idle, never per keystroke for documents over 5,000 words.

### Style check

An optional, deterministic check (View › Style Check, off by default) underlines filler words, redundant phrases, doubled words and wordy phrases with a plain-English alternative, as iA Writer's style check does. It runs in Rust (`writer-rules`, adapted from Textus's rules engine, English only, using the public-domain plainlanguage.gov word list Textus ships) on the current paragraph when typing pauses for 1 second. It never changes the text; hovering an underline shows the suggestion. It is not AI and makes no network calls.

### Syntax Highlight and readability

Syntax Highlight (View › Syntax Highlight, ⌘⇧H, off by default, per tab like the Style check) colors adjectives, nouns, adverbs, verbs and conjunctions and puts a faint wash behind repeated words, as iA Writer's syntax highlight does. View › Highlighted Words picks which of the six show; the choice is saved in settings (`writing.syntaxParts`) and starts as adjectives, adverbs and repeated words, because coloring every noun and verb turns the page into a rainbow. The colors are each hue mixed with the ink color, so they stay muted in light and dark.

- **Tagging** runs in Rust (`writer-rules/src/syntax.rs`, the `syntax_highlight` command) with Apple's NaturalLanguage framework (`NLTagger`, lexical class and lemma schemes). It ships with macOS, runs on the Mac with no network and no model to download, reads words in context ("run" as noun or verb), and tags English plus the other languages Apple supports. A 200-word paragraph takes under 1 ms after the first call. Linux has no tagger, so there no word gets a part of speech, and Repeated Words works without lemmas: in English text, a word the paragraph uses twice, by its lowercase form, outside a list of function words. View › Highlighted Words shows only Repeated Words on Linux.
- **Repetition**: a noun, verb, adjective or adverb is repeated when its paragraph has another word with the same lemma ("painted" and "paints"), leaving out auxiliaries and a short list of common words.
- **Scheduling** shares the Style check's paragraph scheduler (`paragraphCheckPlugin` in `style-check.ts`): turning it on tags every paragraph; afterwards only edited paragraphs, once typing pauses for 1 second. An edit uncolors only the words it touches, so the rest of the paragraph keeps its colors while the writer types. Every tagged word carries all its classes, and the editor's `data-syntax` attribute tells CSS which to show, so changing the choice tags nothing again. Words in code, links and paths are left alone.
- **Readability** is the Flesch Reading Ease (206.835 − 1.015 × words per sentence − 84.6 × syllables per word, 0 to 100, higher is easier), computed by `stats.ts` for the selection or else the document, and named with Flesch's bands ("plain English" is 60 to 69). Each line counts as at least one sentence, so headings and list items don't run into the next sentence. Syllables come from vowel groups less a silent final "e". It is shown from 10 words on, is computed only while Syntax Highlight is on, and assumes English. After an edit it waits until typing pauses for 1 second, since the status line is hidden while the writer types; per keystroke it would add about 1 ms on a 5,000-word document.

### The editor's public surface

`src/editor/editor-handle.ts` is the only thing the rest of the app may import from `src/editor/`. It has no knowledge of AI; the review layer is built on it.

```ts
export interface EditorHandle {
  view: EditorView;                       // for decorations and transactions only
  markdown(): string;                     // the file contents a save would write
  blocks(): Block[];                      // top-level blocks with ids, text and ranges
  onChange(cb: (tr: Transaction) => void): () => void;
  onIdle(ms: number, cb: () => void): () => void;
  addPlugin(plugin: Plugin): void;        // how src/review attaches its plugins
  replaceBlocks(from: number, to: number, markdown: string): void; // one transaction, one undo step
}

export interface Block {
  id: string;        // FNV-1a hash of the block's Markdown, 4 base-36 chars, "-2" for repeats
  kind: string;      // node type name
  markdown: string;  // the block's own Markdown
  from: number; to: number; // ProseMirror positions
}
```

`blocks()` and the block id scheme are adapted from Textus's `doc-blocks.ts` and `doc-markdown.ts`. They live in the editor because they describe the document, not AI; nothing in them calls a model.

## 5. Documents, library and files

### A document is one `.md` file

The alternative was a library-style document: a folder or bundle per document holding the Markdown, its images and its AI state (like TextBundle or Scrivener). It would keep comments and pictures together with the text. Still doesn't do this because the costs fall on the writer's everyday work: Finder, Git, Obsidian, other editors and iCloud on an iPhone all see a folder instead of a file, a bundle hides the Markdown inside a package, and Greg's brief makes the Markdown file the source of truth. Images already work with a plain file through a relative `images/` folder, and AI state does not belong in the writer's files at all.

So the file on disk is exactly what the writer wrote, and it opens correctly in any other Markdown tool.

### The library is Still's own folder

Still does not work across the writer's filesystem. It has one library folder, `~/Still`, created on first launch, and every document lives inside it. This is how Obsidian treats a vault. iA Writer on macOS keeps its library in its own iCloud Drive folder, which the writer can also choose here.

- **First launch** creates `~/Still` and opens a welcome document in it. The welcome screen has a **Use another folder…** link, for example to put the library in iCloud Drive so drafts reach other devices.
- **Settings › Library** shows the folder and can move it. Moving copies the folder to the new place, checks the copy, and only then removes the old one.
- **Subfolders** are the writer's own organization (one per project, say), and they are real folders on disk, so Finder, Git and other editors see the same structure. The sidebar shows them as a tree, with "No pages" under an empty open folder and a page count beside a closed one. A folder's context menu has New Page (an untitled tab saved into that folder), New Folder…, Rename… (inline, in place), Show in Finder and Move to Trash…, which asks first when the folder holds pages (an empty folder goes without asking). Dragging a folder onto another folder, or onto the Library heading, moves it there; a folder can't be dropped into itself or a folder inside it, or onto a folder of the same name. Renaming, moving or trashing a folder carries everything inside: open tabs follow a rename or move, tabs of trashed pages close as for a trashed document, each window's folder for new documents follows a rename or move, or falls back to the top level, and margin feedback and the per-page AI setting follow every page inside.
- **What the sidebar shows:** `.md`, `.markdown` and `.txt` files and the folders that hold them. Hidden entries are skipped. Still creates no files of its own in the library: no `.writer` folder, no sidecars. Still's own state lives in the app data folder.
- **Files from elsewhere** come in through File › Import… (⌘⇧I) or by dropping them on the window or the Dock icon (on Linux, the window, or `still <file>` from a terminal or a launcher). Still copies them into the library, together with any images they link to with relative paths, and opens the copy. The original is never touched. Still does not register as an editor for `.md` files in Finder, or for any file type in its Linux `.desktop` file, so double-clicking a Markdown file elsewhere keeps opening it in whatever app the writer already uses.

Because every file is in a folder Still watches, the writer has no reason to rename files in Finder. When it happens anyway, Still usually keeps the margin feedback (section 9).

### Creating and naming

- ⌘T opens a new tab with an untitled document (File › New Window opens a window with one, and has no shortcut). Nothing is written until the writer types.
- On its first autosave, the document is saved in the library folder selected in the sidebar (the library's top level by default) under a name taken from its first line (cut to 60 characters, characters that aren't allowed in file names removed, `-2` added if the name is taken). The file name always follows the first line: every save, and opening a document whose first line was changed elsewhere, renames the file to match. This holds for every document in the library, including the welcome document and imported files, so the sidebar's title and the file name stay the same; there is no separate Rename command. Files outside the library (writing memory) keep their names.
- Move works in the sidebar, through Move To… or by dragging a page onto a folder (or onto the Library heading for the top level), and stays inside the library. Escape cancels a drag. Folders move the same way, by dragging. Delete moves the file to the Trash with `NSFileManager trashItemAtURL`, so it can be restored.

### Saving

- **Autosave** writes 1 second after the last change, and immediately when the window loses focus, closes or the app quits. There is no Save command and no "unsaved changes" dialog; ⌘S forces an immediate save for habit's sake.
- **Atomic writes**: Rust writes to a temporary file in the same folder, `fsync`s it and renames it over the original. A crash mid-save leaves the old file intact.
- A save is skipped when the content equals what was last written.
- Files must be UTF-8. A file that isn't opens read-only with a notice.

### Changes made by other apps

Rust watches each open document's folder with `notify` (FSEvents on macOS, inotify on Linux) and tells the window when its file changes.

- If the window has no edits since the last save, it reloads the file and keeps the caret in the same block where possible.
- If it does, a quiet bar at the top offers **Keep mine** (overwrite on next save) or **Use the file on disk**.
- If the file is deleted or moved away, the window keeps the text and offers to save it again where it was.

The sidebar's lists also refresh from the same watcher.

### Library search

The sidebar's search field matches file names first, then file contents. Rust walks the library (skipping hidden folders and anything over 5 MB), searches case-insensitively, and returns up to 200 hits with a line of context, streaming results so the first appear at once. No index is kept; a library of a few thousand files searches in well under a second on a modern Mac, which is enough for version 1.

### Where Still keeps its own state

Everything is under `~/Library/Application Support/<bundle id>/`:

| Path | Contents |
|---|---|
| `settings.json` | All settings (section 6). Written atomically. |
| `windows.json` | Open windows with their tabs, frames, caret positions and Practice panel widths, restored on launch. |
| `feedback/<hash>.json` | Margin feedback for one document, keyed by an FNV-1a 64-bit hash of its path (section 9). |
| `ai-off.json` | The paths of pages the writer turned AI off for (section 7). |
| `practice.json` | The active Practice plan, the current session, completed sessions and each session's draft path (section 20). |
| `memory/` | Writing memory as Markdown files (section 11). |
| `preferences/events.jsonl` | Accept and dismiss decisions, without document text (section 11). |
| `cache/reviews.json`, `cache/web/` | Results of past reviews and fetched pages, so unchanged text is never sent twice. |
| `nanocode/` | Nanocode's home folder (`NANOCODE_HOME`), so nothing lands in `~/.nanocode`. |

API keys and sign-in tokens are not here; they are in `secrets.json` beside it, readable only by the writer's user (section 13).

## 6. The desktop shell, on macOS and Linux

### Windows and menus

- Windows are created by Rust (`WebviewWindowBuilder`), on the Mac with `titleBarStyle: Overlay` and a hidden title. Windows remember their frame.
- **Tabs are Still's own**, drawn in the webview, not macOS window tabs, because the native tab bar can't stay hidden until the pointer comes near. Each tab has its own document session and editor (so its own undo history); every tab stays mounted and only the one in front shows. ⌘T opens a tab after the current one, ⌘W closes the tab (saving it first; the only tab gives way to an untitled one, and an empty untitled tab closes the window), a document moved to the Trash closes its tab unless the tab holds text the file never got (its bar offers Save it again and Close without saving), and a tab whose text can't be saved because of a conflict stays open until the writer picks a version. ⌃1 to ⌃8 select tabs 1 to 8 and ⌃9 the last tab, as ⌘1 to ⌘9 do in browsers; ⌘1 to ⌘6 stay with the headings. ⌃Tab and ⌃⇧Tab cycle; macOS keeps those keys for moving focus, so the window handles them itself as well as listing them in the Window menu. macOS's "Switch to Desktop N" shortcuts also use ⌃1 to ⌃9; they are off by default, and win when turned on.
- **Opening a document** from the sidebar, an import or the Dock selects its tab in whichever window has it; otherwise it opens in a new tab of the window used last (an empty untitled tab in front gives way to it). ⌘-click in the sidebar opens a window of its own. Rust queues each request for the target window and nudges it with an `open-requests` event; the window drains the queue (`take_open_requests`) when it starts and on every nudge, so a request made before the window has loaded, such as a Dock drop that launches Still, isn't lost.
- **The traffic lights follow the tab bar** on the Mac: Rust hides and shows the window's standard buttons with `standardWindowButton(…).setHidden` (objc2-app-kit), starting hidden. The revealed bar's empty space drags the window.
- The app reopens the windows open at quit, each with its tabs (those with a file), the tab in front and their carets (`windows.json`).
- The menu bar is built in Rust (`menu.rs`) with Tauri's menu API: Still, File, Edit, Format, View, Window, Help. An **AI** menu appears only once a provider is set up. Menu items send events the focused window handles, so every command also has a keyboard shortcut and no on-screen button is needed.

### On Linux

Still builds and runs on Linux, on x86_64 with WebKitGTK 4.1 in place of WKWebView. The Mac app is unchanged; on Linux each Mac-only piece gets the nearest Linux equivalent or goes without. Rust code that differs sits behind `cfg(target_os = …)`, and the frontend asks `src/platform/system.ts`.

| On the Mac | On Linux |
|---|---|
| The page runs under an overlaid title bar; the traffic lights hide and show with the tab bar | The system's title bar and buttons stay. The tab bar still reveals at the top of the page; `set_window_chrome` does nothing. |
| One menu bar at the top of the screen, with a Still menu | A GTK menu bar in each window, without a Still menu: Settings… ends Edit, Quit ends File, About Still is in Help. Services, Hide, Show All, Minimize and Zoom are left out. |
| ⌃1–⌃9 pick a tab; ⌘-click opens a window | Alt+1–Alt+9 pick a tab, because Ctrl+1–Ctrl+6 are the headings. Ctrl-click opens a window. Shortcut hints in the UI say Ctrl, Alt and Shift. GTK menus don't take Tab shortcuts, so Ctrl+Tab and Ctrl+Shift+Tab work through the window's own handler, as on the Mac. |
| Closing the last window keeps Still running; the Dock opens a new one | Closing the last window quits Still. `windows.json` keeps that window, saved when the close began, so the next launch restores it. |
| macOS starts Still once and hands it files dropped on the Dock | `single_instance.rs`: a launch first offers its command-line files to a running Still over `$XDG_RUNTIME_DIR/com.gregthegreek.still.sock` and exits if one answers. The running Still opens those files as it does Dock drops, or brings its last window forward. Files named at the first launch open the same way. |
| `still://` in Info.plist brings Still to the front | `x-scheme-handler/still` in the `.desktop` file launches `still`, which hands off to the running Still and brings it forward. The .deb registers it; an AppImage registers it only if the desktop integrates the AppImage. |
| Spell check from macOS, turned on through `NSUserDefaults` | WebKitGTK's spell check through Enchant, in the first language the locale names (US English under a C or POSIX locale), with whatever Hunspell or Aspell dictionaries are installed. |
| Syntax Highlight colours parts of speech from NaturalLanguage | Repeated Words only, by exact word (section 4). |
| Move to Trash with `NSFileManager` | GIO's trash, which follows the freedesktop.org Trash specification. |
| Links, Help and Show in Finder through `/usr/bin/open` | `xdg-open`. Show in Files opens the folder that holds the file, because Linux file managers have no common way to select one. |
| The .app and DMG, signed with Developer ID and notarized | A .deb and an AppImage, from `tauri.linux.conf.json`, which Tauri merges over `tauri.conf.json` only on Linux. The binary is `still`, not the crate's name, `writer`. |

### Settings

A Settings window (⌘,) with four tabs: **Writing** (font, size, line width, smart punctuation, focus unit, typewriter height, theme), **Library** (the folder and where it is), **AI** (providers, reviewers, limits, memory) and **About** (version, licenses, updates). Settings are one JSON file read by Rust at start and sent to every window; a change is saved by Rust and broadcast as an event.

```json
{
  "version": 1,
  "writing": { "font": "mono", "size": 18, "width": "medium", "smartPunctuation": true,
               "focus": true, "typewriter": true, "focusUnit": "sentence", "typewriterHeight": 0.4, "cursor": "line", "theme": "system" },
  "library": { "folder": "/Users/greg/Still" },
  "updates": { "automatic": false },
  "workspaces": { "revision": 0, "active": null, "items": [] },
  "ai": {
    "enabled": false,
    "providers": [{ "id": "anthropic-1", "kind": "anthropic", "auth": "api_key", "label": "Anthropic" }],
    "ambientModel": { "provider": "anthropic-1", "model": "" },
    "onDemandModel": { "provider": "anthropic-1", "model": "" },
    "reviewers": { "claims": false, "sources": false, "citations": false,
                   "counterpoints": false, "reasoning": false },
    "ambient": { "enabled": false, "maxRunsPerHour": 30, "maxConcurrent": 2,
                 "dailyTokenBudget": 300000 },
    "research": { "enabled": false, "webSearch": "none", "webSearchKey": false,
                  "maxResearchersAtOnce": 3 },
    "memory": { "enabled": true, "learnFromDecisions": true }
  }
}
```

Secrets never appear in this file; `webSearchKey: true` only records that a key is in `secrets.json`.

### Updates

Still includes Tauri's updater, off by default. Settings › About has **Check for updates automatically** (off) and a **Check now** button; nothing contacts the network unless the writer uses one of them. When on, Still checks a `latest.json` attached to the newest GitHub release once a day, and offers the update in a quiet bar; it installs only after the writer agrees (**Install and Restart**). Installing then quits the way ⌘Q does, so every window saves its pages and `windows.json` records the windows and tabs, and Still restarts into the new version with them reopened, in front of other apps. Updates are signed with Tauri's updater key: the public half is in `tauri.conf.json`, the private half and its password are kept in Greg's 1Password ("Writer updater signing key") and nowhere in the repository. Losing the private key means installed copies can never update again. Each release (section 17) attaches `latest.json`, the `.app.tar.gz` update archive and its signature alongside the DMG.

### Tauri configuration

- `tauri.conf.json`: `bundle.targets: ["app", "dmg"]`, `macOS.minimumSystemVersion: "13.0"`, one file association for `.md`, `.markdown` and `.txt` with `LSHandlerRank` None (so the Dock icon accepts dropped files while Finder never picks Still to open them), a strict CSP (`default-src 'self'; img-src 'self' asset: data:; style-src 'self' 'unsafe-inline'`), and the asset protocol scoped at runtime to the library folder.
- `tauri.linux.conf.json`, merged on Linux only: the binary name `still`, `bundle.targets: ["deb", "appimage"]`, and `linux/still.desktop` as the `.desktop` template, which registers `still://` and no file types.
- `capabilities/default.json` grants windows only Still's own commands, `core:event` and `core:window`; dialogs are opened from Rust. There is no filesystem plugin: all file access goes through Still's commands, which check document paths against the library. Explicit imports and exports use native file pickers; workspace import/export never accepts a path from the renderer.
- The webview never talks to the network. Model and web requests happen in Rust.

### Commands

The frontend's only way into Rust. Names and payloads, with `src/platform/commands.ts` holding the matching TypeScript types.

| Command | Does |
|---|---|
| `open_document(path)` → `{ path, text, mtime, readOnly }` | Read a file. `readOnly` is set for a file that isn't UTF-8. |
| `save_document(path, text, expectedMtime)` → `{ mtime }` | Atomic write; fails with `Conflict` if the file changed on disk since `expectedMtime`, or `NotFound` if it is gone. A null `expectedMtime` always writes (Keep mine, Save it again). |
| `create_document(folder, firstLine)` → `path` | Pick a free name and create the file. |
| `move_document(path, folder)`, `trash_document(path)` | File operations; they also move the document's feedback file. |
| `retitle_document(path, firstLine)` → path | Rename a document after its first line (refuses files outside the library). |
| `list_library()` → tree | Folders and documents with titles and dates. |
| `import_files(paths, folder)` → paths | Copy files from elsewhere, with their relative images, into the library. |
| `set_library_folder(path)` | Move the library (copy, verify, then move the old folder to the Trash). |
| `choose_import_files()`, `choose_folder(title)` | Native panels, opened from Rust. |
| `create_folder(parent, name)`, `rename_folder(path, name)` → path, `move_folder(path, folder)` → path, `reveal_in_finder(path)` | Sidebar folder actions. A rename or move sends one `document-moved` for the folder; windows repoint every tab inside it. `trash_document` takes a folder too. |
| `search_library(query)` → streamed hits | Sidebar search over a Tauri `Channel`. |
| `copy_image(docPath, srcPath)` → relative path | For pasted and dropped images. |
| `get_settings()`, `set_settings(patch)` | Read and change settings. Generic patches cannot change `workspaces`. |
| `save_workspaces(expectedRevision, active, items)` → settings | Replace the collection atomically, or fail with `Conflict`. Broadcasts `settings-changed`. |
| `import_workspace()` → text or null, `export_workspace(name, text)` → boolean | Native pickers for one bounded JSON profile. Null or false on cancel. |
| `workspace_suggest(request, layout, catalog)` → text | One on-demand model turn without tools; the client validates the reply before preview. |
| `check_for_update()`, `install_update()` | The opt-in updater (Settings › About). |
| `window_init()`, `set_window_tabs(tabs, active, folder)`, `set_window_practice_width(width)`, `take_open_requests()`, `open_window(path, folder, newWindow)`, `set_window_chrome(visible)`, `open_settings(tab)`, `ready_to_quit()` | Each window's tabs, for `windows.json`, the title and routing file events; opening documents in tabs; the traffic lights; saving before quit. |
| `check_style(text, language)` → findings | Style check for one paragraph (section 4). |
| `syntax_highlight(text)` → words | Parts of speech and repeated words for one paragraph (section 4). |
| `ai_*` | Section 7. |

Events from Rust: `document-changed-on-disk`, `document-moved`, `library-changed`, `settings-changed`, `menu-action`, `open-requests`, `app-will-quit`, `update-available`, and the AI events in section 7.

## 7. The AI subsystem

### Principles in code

- **Off until asked for.** With `ai.enabled` false, the frontend loads none of `src/review/` (it is a lazy-loaded chunk), Rust never starts the AI thread, and no network request is made except a sign-in or Test connection the writer starts in Settings › AI. The editor is the whole app.
- **Every page has its own switch.** While AI is on, the window's bottom-right corner, beside the review status dot, shows a faint **AI on** (a small filled dot) or **AI off** (a hollow one), hidden while the writer types like the status line; it stays put when the formatting bar lifts the status line. Clicking it turns AI off or back on for that page alone, in every window showing it. A page with AI off loads no review layer, shows no cards and starts no review, edit or research, as if AI were off in Settings; Rust also refuses `ai_submit`, `ai_propose` and `ai_research_start` for it and drops its queued work when it is turned off. With AI off in Settings, no page uses AI and the corner shows nothing. The list of pages with AI off is `ai-off.json` in Still's data folder, not front matter, so the Markdown stays plain. It follows renames, moves (of the page or a folder holding it), the library's move and an untitled page's first save; a page sent to the Trash keeps its entry. A rename made outside Still loses it, since an off page has no feedback quotes to recognize it by, and AI is on again for the renamed file.
- **Every feature has its own switch.** Each reviewer, ambient review, research, memory and learning from decisions can be turned on or off separately, and each needs a provider to be on.
- **The document changes only on Accept.** No AI code path calls anything that writes the document except `EditorHandle.replaceBlocks`, and only the Accept handler of a proposal calls that (section 12).
- **Silence is a valid answer.** Every reviewer can return no comments, and most of the time should.

### The writer-ai crate

`writer-ai` is a library crate with no Tauri dependency. The app crate creates one `Ai` value at start (only if AI is enabled) and forwards commands to it.

```rust
pub struct Ai { /* shared context, scheduler, research runs */ }

impl Ai {
    // `model` is the app's one `providers::Router`, which Test connection
    // (`providers::test`) shares while AI is off, or a scripted model in tests.
    // `rt` is the app's Tokio runtime; Nanocode gets a thread of its own.
    pub fn with_model(dirs: AiDirs, settings: AiSettings, secrets: Arc<dyn SecretStore>,
                      model: Arc<dyn ReviewModel>, events: EventSink,
                      rt: tokio::runtime::Handle) -> Result<Ai>;
    pub fn update_settings(&self, settings: AiSettings);
    pub fn submit(&self, req: ReviewRequest);          // ambient or on-demand
    pub fn cancel_document(&self, doc: &str);
    pub fn feedback(&self, doc: &str) -> Vec<Feedback>;
    pub fn decide(&self, doc: &str, id: &str, decision: Decision) -> Result<()>;
    pub fn record(&self, doc: &str, entries: Vec<NewEntry>) -> Result<()>;
    pub fn decisions(&self) -> Vec<DecisionEntry>;
    pub fn thresholds(&self) -> Vec<Threshold>;
    pub fn reset_threshold(&self, reviewer: &str, kind: &str) -> Result<()>;
    pub fn propose(&self, req: ProposalRequest);       // on-demand edits, section 12
    pub fn memory(&self) -> &MemoryStore;
    pub fn research_start(&self, question: String, context: ResearchContext) -> Result<String>;
    pub fn research_cancel(&self, id: &str);
    pub fn research_list(&self) -> Vec<Dossier>;
    pub fn research_get(&self, id: &str) -> Option<Dossier>;
    pub fn shutdown(self);
}

pub type EventSink = Arc<dyn Fn(AiEvent) + Send + Sync>;

// Serialized with #[serde(tag = "type", rename_all = "snake_case",
// rename_all_fields = "camelCase")], as `src/platform/commands.ts` reads it.
pub enum AiEvent {
    // An empty `items` says the block's review ended without cards.
    Feedback { doc: DocKey, block_id: String, items: Vec<Feedback> },
    FeedbackRemoved { doc: DocKey, ids: Vec<FeedbackId> },
    Proposal { doc: DocKey, request_id: u64, proposal: Proposal },
    ProposalFailed { doc: DocKey, request_id: u64, message: String },
    Status { running: usize, queued: usize, paused: Option<PauseReason>,
             runs_this_hour: usize, max_runs_per_hour: u32,
             tokens_today: u64, daily_token_budget: u64 },
    // One reviewer's step on a block (queued, skipped, running, done, failed,
    // cancelled) with a short reason or result, for the activity log.
    Activity { doc: DocKey, block_id: String, reviewer: String, step: ActivityStep, detail: String },
    ProviderError { provider: String, message: String },
    Research { dossier: Dossier },                      // the whole dossier each time
}
```

`SecretStore` is implemented by the app crate over `secrets.json` (section 13); `writer-ai` never stores secrets itself. Every Nanocode type stays inside `harness.rs`; the rest of the crate talks to a small trait, which also lets tests run reviewers against a scripted fake.

```rust
pub trait ReviewModel: Send + Sync {
    // A boxed future so the trait can be used as `dyn ReviewModel`; no async-trait crate.
    fn review(&self, turn: ReviewTurn, cancel: CancelToken)
        -> Pin<Box<dyn Future<Output = Result<ReviewOutput, ModelError>> + Send + '_>>;
}
```

### Commands and events for AI

| Command | Does |
|---|---|
| `ai_page(doc)`, `ai_set_page(doc, on)` | Whether AI is on for one page, and turning it off or on there; the change goes to every window as the `ai-page` event. |
| `ai_submit(request)` | Queue a review of one block (from the ambient trigger or "Review this"). |
| `ai_cancel(doc)` | Drop queued and running work for a document, for example when its window closes. |
| `ai_feedback(doc)` | Saved feedback for a document, on open. |
| `ai_decide(doc, id, decision)` | `helpful`, `dismiss` or `never` ("don't flag this kind again"). |
| `ai_record(doc, entries)` | Log decisions made outside a card: proposal change kinds and "Remember this?" answers (section 11). |
| `ai_decisions()`, `ai_thresholds()`, `ai_reset_threshold(reviewer, kind)` | What Still learned, for Settings › AI. |
| `ai_propose(request)` | On-demand edit request (section 12); answered by a `proposal` or `proposal_failed` event. |
| `ai_providers()`, `ai_add_provider(provider)`, `ai_remove_provider(id)`, `ai_test_provider(id)` | Provider setup (section 13). |
| `ai_sign_in_start(kind)`, `ai_sign_in_finish(kind, code)`, `ai_sign_in_cancel(kind)` | Subscription sign-in. `start` opens the browser and returns `{type:"browser", url, paste}` for Claude or `{type:"deviceCode", verificationUrl, userCode}` for ChatGPT. `finish` with an empty code waits for the browser (Claude's loopback redirect, or ChatGPT's approval) for up to 15 minutes, as long as Claude's login lasts, and Claude's page in the browser says "Connected" only once the tokens are saved; with a code it completes a pasted Claude code. Sign-in and `ai_test_provider` work while AI is off; Settings tests a new sign-in right away. Removing a subscription provider signs out. |
| `ai_set_search_key(service, key)` | Store or remove a web search service's key. |
| `ai_memory_list()`, `ai_memory_open(id)`, `ai_memory_delete(id)`, `ai_memory_add(memory)` | Memory management. |
| `ai_research_start(doc, question, context)`, `ai_research_cancel(id)`, `ai_research_list()`, `ai_research_get(id)`, `ai_research_save(id, folder)` | Research (section 10). |

A `DocKey` is the document's absolute path, or `untitled:<window label>:<tab id>` before its first save; feedback for an untitled document is kept in memory only.

Events go out on one Tauri event, `ai`, carrying `AiEvent` as JSON. Each window ignores events for other documents.

## 8. Ambient review

Ambient review is the feature that sets Still apart, and the one most likely to make it annoying. The design goal is that a writer who turns it on forgets it is there until a card appears that was worth reading.

### The flow

```
writer finishes a sentence or paragraph
  → ambient-trigger.ts decides the block has settled          (frontend, no network)
  → ai_submit { doc, block id, block Markdown, context }
  → scheduler: dedupe, prefilter, budget, queue                (Rust, no network)
  → reviewer turn through Nanocode                            (network)
  → validate, anchor, threshold, dedupe against existing cards (Rust)
  → AiEvent::Feedback → notes plugin places cards in the margin (frontend)
```

### When a block has settled

`src/review/ambient-trigger.ts` watches transactions through `EditorHandle.onChange` and keeps, for the block holding the caret, the time of its last edit. A block is submitted when one of these happens:

- **Sentence end:** the writer types `.`, `?`, `!` or `…` (optionally followed by a closing quote or bracket) and then pauses 2 seconds. Only sentence-scope reviewers run.
- **Paragraph end:** the caret leaves an edited block (Enter at its end, arrow keys or a click elsewhere), or the writer pauses 6 seconds inside an edited block. All enabled reviewers run.

It never submits during IME composition, while text is selected, for blocks under 8 words, for headings, code blocks, tables, footnotes or `source_block`s, or while the window is in the background. Each submission carries the block's id, its Markdown and its plain text (ProseMirror's `textContent`), plus the document's title, the heading path above the block, and the two blocks before it and the one after it as context. Rust splits the block into sentences with `unicode-segmentation`.

The timing pattern (sequence-numbered debounce, staleness check before acting on a reply, 30-second backoff after failures) comes from Textus's grammar check (`grammar-check-plugin.ts`, `debounced-task.ts`).

### The scheduler

`writer-ai/src/scheduler.rs` turns many cheap submissions into few model calls. In order:

1. **Supersede.** A newer submission for the same block position cancels any queued or running review of the older text (`Turn::cancel`).
2. **Dedupe.** The cache key is the reviewer id plus a hash of the block's normalized text (lowercase letters and digits only). A block that reads the same as one already reviewed is never sent again, even across launches (`cache/reviews.json`, 5,000 entries, least recently used dropped). Changing punctuation, capitals or spacing therefore costs nothing.
3. **Prefilter.** Each reviewer declares deterministic triggers (below). A reviewer whose triggers don't match the block is skipped without a model call. Most sentences match no trigger for most reviewers.
4. **Budget.** At most `maxRunsPerHour` reviewer turns per hour (default 30) and `dailyTokenBudget` tokens a day (default 300,000), counted from Nanocode's reported usage. When either is reached, ambient review pauses until the window rolls over, and the status dot in the status line says so. On-demand reviews ignore the hourly cap but count toward the daily budget.
5. **Queue.** A semaphore allows `maxConcurrent` turns at once (default 2). The queue is per document, newest first; work for a closed window is dropped.
6. **Backoff.** A provider error pauses that provider for 30 seconds, doubling to 10 minutes; a rate-limit response honors its retry-after time.
7. **Offline.** If the network is unreachable, ambient review pauses quietly and resumes on the next submission after a successful probe.

### Seeing what it does

Most submissions end without a model call, so a quiet margin doesn't say whether review is working. For writers, the status dot shows only while a reviewer runs or while review is paused. **View › Review Activity** (⌘⌥⇧A) turns on developer mode, saved per Mac: the dot then stays, faint while idle, and clicking it opens a log of each step, newest first. The log shows a block sent or not sent and why (from the trigger), and each reviewer queued with the triggers it matched, skipped and why, running on which model, done with its result, time and tokens, failed, or cancelled by newer text (from `AiEvent::Activity`). It also shows pauses, plus this hour's runs and today's tokens against their limits. The log keeps the last 200 steps per window, even while developer mode is off.

### Reviewers

Five reviewers ship, matching the brief. Each is one Markdown file in `writer-ai/prompts/`, compiled in with `include_str!`. The header is a fixed set of `key: value` lines parsed by a few lines of Rust (no YAML library):

```markdown
---
id: claims
name: Needs evidence
scope: sentence
triggers: number, percent, statistic-word, quotation, causal, generalization, superlative
tools:
max_comments: 2
min_confidence: 0.7
---
You read one passage of a draft. Find claims that a careful reader would want supported ...
```

| Reviewer | Scope | Triggers | Tools | Comments on |
|---|---|---|---|---|
| `claims`: Needs evidence | sentence | numbers, percentages, "studies show"-style words, quotations, causal words ("because", "leads to"), generalizations ("always", "everyone"), superlatives | none | Claims a careful reader would want supported, and nothing the writer marks as opinion or that is common knowledge. |
| `sources`: Finds sources | follows `claims` | runs only on a `claims` card, when research is on | `search_web`, `search_papers`, `fetch_page` | Adds up to three supporting and up to two contradicting sources to that card, each with a quoted excerpt. |
| `citations`: Checks citations | paragraph | a link, a footnote reference, a bracketed citation, or a quotation of 8+ words | `fetch_page`, `check_quote` | Only citations that don't hold up: source unreachable, quote not found, figure differs, claim stronger than the source. |
| `counterpoints`: Other views | paragraph | 60+ words and an argumentative marker ("should", "must", "therefore", "clearly", "I argue") | none | The strongest counterargument or overlooked perspective, at most one. |
| `reasoning`: Reasoning check | paragraph | 60+ words and a reasoning marker ("therefore", "so", "because", "proves", "means") | none | Gaps in logic: unsupported leaps, circularity, false dichotomy, correlation taken as cause. At most one. |

Chaining `sources` after `claims` means the expensive search step runs only for a claim that already earned a card, never speculatively.

### A reviewer turn

Every turn is built the same way (`reviewers.rs`):

- **System prompt:** a shared preamble (who the writer is, that the writer is the author, that silence is preferred, that comments must quote the passage exactly), then the reviewer's instructions, then up to 4,000 characters of selected writing memory (section 11), then the writer's standing preferences learned from decisions.
- **User message:** the context blocks marked read-only, then the block under review with its sentences labelled `[#k3f9]`, `[#k3f9.2]` and so on (Textus's labelling).
- **Tools:** only those the reviewer lists, plus `submit_review`. Nanocode's own tools are all off (section 13).
- **Ending:** the reviewer must call `submit_review` exactly once:

```json
{
  "comments": [
    {
      "sentence": "k3f9.2",
      "quote": "three times more likely",
      "kind": "statistic",
      "comment": "This figure needs a source; it reads as precise.",
      "confidence": 0.82,
      "sources": [{ "url": "https://…", "title": "…", "excerpt": "…", "stance": "supports" }]
    }
  ]
}
```

An empty `comments` list is the expected result most of the time.

### What reaches the margin

Rust checks every comment before the writer sees it (`anchors.rs`, adapted from Textus's `check_target`):

1. `sentence` must name a sentence of the reviewed block, and `quote` must occur exactly once in that sentence's plain text. Quotes are matched against plain text, not Markdown, so a quote maps straight to ProseMirror positions without dealing with markup. Otherwise the turn gets one chance to correct it (the tool returns an error message), then the comment is dropped.
2. `confidence` must reach the reviewer's `min_confidence`, raised by learned preferences (section 11).
3. The comment must not repeat a card already on that block, open or dismissed (same reviewer, same quote, and comment text with a normalized word overlap above 60%).
4. At most `max_comments` per reviewer per block, and at most 3 cards per block in total, highest confidence first.

## 9. Margin feedback

### Placing a card

When an `AiEvent::Feedback` arrives, `src/review/notes-plugin.ts` (adapted from Textus's `review-notes-plugin.ts`) finds the block the review was for. A block's id changes as soon as its text does, so the trigger also remembers the block's ProseMirror range at submission and maps it through every transaction while the review runs (as Textus's `pending-mapping.ts` does). The plugin looks for the quote in the current text of that range; if the quote is gone or no longer unique, the card is dropped. Otherwise the plugin stores the quote's range in its state.

The plugin maps every range through every transaction (`mapping.map(from, 1)`, `mapping.map(to, -1)`), so a card stays on its words as the writer types around them. If the writer edits inside the quoted words, the card is marked "text changed" and its words fade, while its background stays opaque; if the words are deleted, the card goes away.

The anchored words are not highlighted while the writer types. A card's words get a soft underline only while the pointer is over the card, or the card is selected. This keeps the text clean.

### The margin

- `margin-layout.ts` extracts Textus's `stackCards`: measure each anchor's top, sort, push cards down so they don't overlap (8 px gap), shrink cards in a crowded run, and collapse a paragraph's cards into one "3 notes" chip when they drift more than 220 px from their text. Clicking a shrunk card, a chip or a "3 notes" chip opens its cards whole where they stand, and the cards below move down to make room.
- The column moves left to make room only while there are cards, with a short animation. If the window is too narrow for a 260 px margin, cards become small dots at the right edge of the text, and clicking one opens the card in a popover.
- ⌘⇧M hides or shows the margin. Hidden cards still arrive and wait.

### A card

A card shows the reviewer's name, the comment, any sources (title, site, the quoted excerpt, and whether it supports or contradicts), and three actions: **Helpful**, **Dismiss**, and a menu with **Don't flag this kind of thing again** and **Copy**. Sources open in the default browser. A card with a suggested rewording (section 12) also has **Show edit**.

### Persistence

Feedback for a document is saved in `feedback/<hash>.json`:

```json
{
  "path": "/Users/greg/Documents/Still/Essay.md",
  "items": [{
    "id": "f_01J…", "reviewer": "claims", "kind": "statistic",
    "quote": "three times more likely", "before": "…up to 32 characters…", "after": "…",
    "comment": "…", "sources": [], "confidence": 0.82,
    "status": "open", "created": "2027-01-04T10:12:00Z"
  }]
}
```

On open, each open card is placed again with Textus's own-notes algorithm (`own-notes.ts`, `locateOwnNotes`): find every occurrence of `quote` and choose the one whose surrounding text best matches `before` and `after`. A card that can't be placed is dropped. Dismissed items stay in the file, without being shown, so the same comment isn't raised again; they are removed after 90 days. Renaming or moving a document through Still moves its feedback file. A rename made outside Still (in Finder, by Git, by a sync service) is caught by the library watcher: when a feedback file's document disappears and a new file appears within 5 seconds whose text contains at least half of the feedback's quotes, the feedback moves to the new path. Otherwise it is dropped after 30 days.

## 10. Research and fact-checking

Textus has no standalone research engine or fact-checker; both live inside its long-form paper pipeline (`crates/ai/src/paper/`, 11,600 lines). Still takes the small, self-contained parts underneath and builds the two reviewers above on them.

### Tools

Defined in `writer-ai/src/web.rs` and registered with Nanocode as typed tools (section 13):

| Tool | Does | Adapted from |
|---|---|---|
| `search_papers(query)` | Scholarly search through OpenAlex and arXiv. No key needed, so research works out of the box. | Textus `web/scholar.rs` |
| `search_web(query)` | General web search through the service the writer chose: Brave, Tavily or Exa with the writer's own key, or a SearXNG server address. Off when none is set up. | Textus `web/search.rs`, cut to these four |
| `fetch_page(url)` | Fetch a public page and return its readable text, up to 30,000 characters. Refuses private and loopback addresses, pins the connection to the checked address, follows redirects only on the same host (or out of a `doi.org` link to the publisher, since that is what a DOI is for), and stops at 8 MB. | Textus `web/fetch.rs` |
| `check_quote(url, quote)` | Deterministic check that a quotation or figure appears in a fetched page. | Textus `paper/grounding.rs` |

Per turn, a reviewer gets at most 3 searches and 5 page fetches. Search results are cached for 5 minutes and pages for a day in `cache/web/`. A page's text is converted from HTML with `dom_query`. Sources found in a turn are numbered with Textus's `SourceBook` so cards can cite them.

### Checking a citation

The `citations` reviewer does as much as possible without a model:

1. Rust extracts the block's links, footnote references (resolved against the document's footnote definitions) and quotations.
2. For each cited URL it calls `fetch_page`. An unreachable source becomes a card directly, with no model call.
3. For each quotation or figure with a source, it runs `check_quote`, taken nearly verbatim from Textus's `grounding.rs`: text is reduced to letters and digits for comparison, numbers are normalized ("1,200" equals "1200", "3,5" equals "3.5", "thousand", "million" and "billion" are scaled).
4. Only then does the model see the passage, the excerpts and the deterministic results, and return a verdict per claim using Textus's verdict set: `supported`, `unsupported`, `wrong_source`, `overstated`. Only the last three become cards.

### The Research command

**Research** (AI menu, ⌘⇧E) takes a question, or the selected passage, and returns a dossier: short notes, each a claim with its evidence, an optional exact quote, and numbered sources, grouped by sub-question. It is Textus's research loop (`crates/ai/src/paper/research.rs`, `helper.rs`, `notes.rs`, `delegate.rs`, `budget.rs`, `prompts/research.md`) moved onto Nanocode. The rest of Textus's paper pipeline, which writes the paper itself, is not taken (section 14).

The loop works like this:

1. **Plan.** One tool-free turn splits the question into 3 to 6 research questions, specific enough to search, none repeating another. The document's title, the heading path and the selected passage go with it as context. It returns them through a `submit_plan` tool (`{ "questions": [...] }`), the same structured-output workaround as `submit_review`. Textus's `plan` prompt is adapted, with its genre and length placeholders removed.
2. **Research.** One researcher per question, at most 3 at once. Each is a short-lived Nanocode agent with the `helper` prompt and the tools `search_papers`, `search_web` (when set up), `fetch_page`, `add_note` and `delegate_task`. It ends when it replies with one short line, runs out of budget, or reaches 3 minutes.
3. **Notes.** `add_note { claim, evidence, quote?, sources: [n] }` is Textus's `NoteTaker`, adapted. A note must cite a source number this research has actually seen. Its quote must appear in what that source showed (a page's text, a result's snippet, a paper's abstract), checked by `grounding.rs`. A figure the source doesn't give is sent back once, then kept and marked `unmatched`. Each note keeps the source's passage as `excerpt` and a `grounding` of `read`, `snippet` or `unchecked`, so nothing unsourced enters the dossier silently.
4. **Narrower parts.** `delegate_task { part }` lets a researcher hand off one narrower part (a case, a data set, a dispute) at most twice. Still implements this as its own tool: the handler spawns another short-lived agent with the `part` prompt and no `delegate_task`, awaits it, and returns the notes it kept. Nanocode's subagents stay off, so Still keeps control of the budget and the concurrency cap (Textus's `delegate.rs`).
5. **Shared state.** All researchers in one run share one `SourceBook` (one number per source for the whole dossier) and one budget, both behind an `Arc<Mutex<…>>` in `writer-ai` (Textus's `SharedBudget` and `WebPlan`). The default budget is 20 web searches, 25 scholarly lookups and 30 page reads per run. A tool called after its budget is spent tells the model to finish.

Each question's notes are saved as soon as its researcher ends, so a cancelled or failed run keeps what it found.

**Where the dossier appears.** A research panel slides in from the right, in place of the margin while it is open. It shows the questions, each question's state while it runs, and the notes as they arrive. Each note links its sources and offers **Copy with citation** and **Insert citation**. Insert goes through a proposal (section 12) like any other change to the text. Dossiers are saved in the app data folder as `research/<id>.json`, listed under AI › Past Research and, the latest three, in a Research section at the foot of the library sidebar, and never written into the library. **Save as document** is the one exception: on request, it writes the dossier into the library as a Markdown file, which is an explicit action by the writer.

**Commands and events.**

| Command or event | Does |
|---|---|
| `ai_research_start(question, context)` → `id` | Start a run. |
| `ai_research_cancel(id)` | Cancel every agent in the run (`Turn::cancel`). |
| `ai_research_list()`, `ai_research_get(id)` | Past dossiers. |
| `ai_research_save(id, folder)` | Write the dossier into the library as Markdown. |
| `AiEvent::Research { dossier }` | The whole dossier (questions and their states, notes, cited sources, budget) on every change, for the panel. |

**Testing.** Textus's `research_tests.rs` drives the loop with a scripted model. It is ported to Still's `ReviewModel`-style trait so plan, grounding, budget sharing and delegation are tested without a network.

## 11. Writing memory and preference learning

### Memory

Memory holds what the AI should know about the writer and their work: requirements ("never use semicolons"), preferences ("British spelling"), style, and project context. It is plain Markdown, one file per memory, in the format Textus uses:

```markdown
---
kind: preference          # requirement | preference | style | project
scope: personal           # personal | project:<top-level folder>
created: 2027-01-04
updated: 2027-01-04
source: decision          # written | decision | conversation
---
Prefers British spelling.
```

- Personal memory is in `memory/personal/`. A project is a top-level folder in the library, and its memory is in `memory/projects/<folder name>/` (moved along when the folder is renamed in Still). A style profile, written by the writer or drafted from samples on request, is `style.md` in either folder.
- Settings › AI › Memory lists every memory with Open and Delete. Open shows the file in a normal Still window, so the writer edits memory with the same editor. The library watcher doesn't cover the memory folder, so a change made by another app while the window is open shows up as a conflict at the next save. Still never shows a memory to the model that the writer can't see here.
- Selection for a request is adapted from Textus's `memory/select.rs`: requirements always go; the rest are ranked by word overlap with the passage and by recency, up to 4,000 characters.
- New memories come from three places only: the writer writing one, the writer answering "Remember this?" after repeated dismissals (below), and the writer asking for one in an on-demand request. Still does not run Textus's automatic after-every-exchange memory pass in ambient review, because it would double the number of model calls.

### Learning from decisions

Every Helpful, Dismiss, Accept and Reject is appended to `preferences/events.jsonl` as `{ reviewer, kind, decision, at }`. Document text is never stored there and the log is never sent to a model.

- **Thresholds:** a reviewer's `min_confidence` for a `kind` rises by 0.05 for each dismissal beyond 60% of the last 20 decisions on that kind, up to 0.95, and eases back as cards are marked helpful. This is deterministic and visible in Settings as "Showing fewer statistic claims because you dismissed most of them", with a Reset button.
- **Asking to remember:** after 3 dismissals in a row of one `kind` from one reviewer, across at least 2 documents, with no Helpful in between, a card asks "Stop flagging this kind of thing?" At most once a day. Yes writes a `requirement` memory; Not now resets the count. This rule is extracted from Textus's `revision-learning.ts`.
- **Edits:** for accepted and rejected proposals (section 12), Textus's `change-kind.ts` classifies the change (a word swap, shorter sentences, contractions, the serial comma) and the same 3-rejection rule applies to each change kind.

## 12. Proposed edits

Ambient reviewers only comment. Changes to the text come only from on-demand requests, and only through Accept.

- **Requests:** with text selected, the AI menu and ⌘J open a small prompt under the selection with presets (Tighten, Clarify, Fix grammar, Rephrase, plus free text). "Show edit" on a card asks for a rewording that addresses that card. A request goes to the on-demand model, with the same memory and context as a review.
- **The answer** is a `propose_edit` call naming blocks and sentences by id, validated in Rust exactly as Textus does (`tools/edits.rs`, `doc_blocks/edit.rs`): an unknown id or an anchor that isn't unique goes back to the model as an error to fix.
- **Display:** the proposal is drawn with decorations only: deleted words struck through in a muted color, new words underlined, both in place. A small bar offers **Accept**, **Reject**, and for multi-sentence rewrites, per-sentence choices (Textus's `sentence-diff.ts`). The document itself is untouched.
- **Accept** calls `EditorHandle.replaceBlocks` once: one transaction, one undo step. ⌘Z after Accept restores the text and the proposal. **Reject** removes the decorations. Either decision is logged for learning.
- **Staleness:** the proposal's ranges map through every transaction like cards do; if the writer edits inside a proposal's range, the proposal is dropped (Textus's `pending-mapping.ts`).
- Undecided proposals are not kept after the window closes. Textus keeps them; Still doesn't, to keep this part small.

A conversation panel for open-ended sparring is not in version 1. The on-demand prompt covers the sparring use ("What would a sceptic say about this paragraph?") with its answer shown as a card in the margin, which reuses the margin instead of adding a chat interface.

## 13. Providers, keys and Nanocode

### What the writer can connect

| Provider | How | Nanocode harness | Notes |
|---|---|---|---|
| Anthropic | API key | `ClaudeHarness` with `ClaudeClient::with_api_key` | Recommended default. |
| OpenAI | API key | `CodexHarness` with `OpenAiAuth::api_key` | |
| Any OpenAI-compatible endpoint that serves the Responses API (Ollama, LM Studio, OpenRouter, a company gateway) | Base URL and optional key | `PiHarness` with `OpenAiEndpoint` | Phase 4 confirms which local servers work (section 19). |
| Local servers that only speak Chat Completions | Base URL | Still's own client, `local_chat.rs`, not Nanocode | Workaround for a Nanocode gap; tool-free reviewers only. |
| ChatGPT subscription | Device-code sign-in in Settings: Still opens the OpenAI page and shows the code with a Copy button, then continues once the writer approves | `CodexHarness` with Nanocode's `ChatGptSubscriptionHost` | Always offered in Settings › AI › Providers, with the warning below. |
| Claude subscription | Browser sign-in from Settings: Still opens Claude's page and finishes by itself through a redirect to a local port, or asks the writer to paste the code if it can't open one | `ClaudeHarness` with `ClaudeClient::subscription` and Nanocode's `ClaudeSubscriptionHost` | Same. Still doesn't read Claude Code's sign-in, and doesn't need Claude Code. |

Subscription sign-in is always offered, at Greg's request. The risk remains: both providers may treat third-party clients differently from their own apps, and Nanocode's README warns that "subscription access remains subject to each provider's terms and enforcement" and that providers "can distinguish third-party clients." Settings shows that warning when the writer picks a subscription. API keys and local models are the supported path.

The writer picks a model for ambient review (a small, fast, cheap model is suggested, from Nanocode's model list for that provider) and one for on-demand requests. **Test connection** runs a one-line request and reports the result in plain words.

### Secrets

API keys, search-service keys and sign-in tokens are stored in `secrets.json` in Still's data folder, a JSON object from account to secret, with accounts `provider:<id>`, `search:<service>`, `subscription:claude` and `subscription:chatgpt`. The file is created owner-only (0600) and rewritten whole through an owner-only temporary file, the way Claude Code and the Codex CLI keep their sign-ins and Textus keeps its keys. The app crate implements `writer-ai`'s `SecretStore` over it; `writer-ai/src/signin.rs` implements Nanocode's two subscription host traits on top of `SecretStore`, and each subscription entry holds `{revision, payload}` so Nanocode's compare-and-swap writes work.

Up to 0.2.5 the secrets were Keychain items (and Secret Service items on Linux). Release builds are ad-hoc signed, so each item's access list and partition name the code hash of the build that saved it, and every update asked for the login password before Still could read its own keys; opening Settings › AI read them all to show "Key in Keychain". A stable self-signed certificate wouldn't help, because macOS names the partition by code hash for anything not signed with an Apple team ID; the data protection keychain needs an entitlement that only a provisioning profile grants. Greg chose the file over Developer ID signing, which needs a paid Apple account. On the first launch without `secrets.json`, Still reads the items its settings name (each provider with a key, each subscription, the chosen search service's key) from the Keychain or keyring once, which asks for the password one last time per item, and writes the file even when it found nothing, so it never reads them again. A writer without saved keys sees no prompt. The old items stay in the Keychain, because a new build may not delete them; removing them by hand in Keychain Access is safe.

On Linux the move reads the desktop keyring through the freedesktop Secret Service, items with attributes `service` (the bundle id) and `account`, over the session bus with `dbus-secret-service`; an item in a locked collection shows the keyring's unlock prompt.

### How Still uses Nanocode

Nanocode is a dependency like any other: `nanocode = { version = "=1.0.0", default-features = false, features = ["codex", "pi"] }`. Still does not fork it, patch it or copy its code. `harness.rs` is the only file that imports it.

- **Its own thread.** Nanocode runs on its own executor, not on Tokio, which Tauri uses. `harness.rs` starts one dedicated thread running `nanocode_executor::Builder::new_current_thread()` and talks to it over `tokio::sync::mpsc` and `oneshot` channels, which work across runtimes. The thread is wrapped so a panic inside Nanocode (its style asserts invariants by panicking) ends the thread, is logged, and restarts it, instead of taking down the app.
- **One runtime, short agents.** At start, `Nanocode::builder()` gets the configured harnesses, `.tools(Tools::builder().without_defaults()…)` with only Still's tools, `.without_cua()`, `.runner_management(false)`, `.without_subagents()` and `.durability(MemoryStore::new()?)`. Each review spawns an agent with the reviewer's instructions, model and thinking level `low`, prompts it once, and drops it. No session outlives its review, and nothing is written to disk by Nanocode. `NANOCODE_HOME` is set to Still's `nanocode/` folder anyway, so any file Nanocode does write stays contained.
- **Plain tool calls.** Claude and Codex harnesses use `direct_tools_for(|_| true)` so tools are ordinary function calls, not Nanocode's Code Mode. Pi uses direct tools already.
- **Tools.** Still's tools are declared with `#[nanocode::tool]` and take typed arguments.
- **Structured output through a tool.** Nanocode has no per-turn JSON schema option, so each reviewer ends by calling `submit_review`, whose arguments are the schema. The handler deserializes them with `serde` (`deny_unknown_fields`) and returns any error to the model to correct once.
- **Cancellation** is `Turn::cancel()` from the scheduler's cancel token. **Concurrency** is the scheduler's own semaphore, since Nanocode only caps subagents.

### What stock Nanocode can't do, and the workaround

| Need | Status in Nanocode 1.0.0 | Workaround without changing Nanocode |
|---|---|---|
| Structured JSON output per turn | Not available (Codex's is per harness; `output_contract` is for subagents only) | `submit_review` tool, validated by Still. |
| Local servers that speak only Chat Completions | Pi needs the Responses API; Codex's chat gateway accepts only loopback and OpenRouter-shaped model ids | `local_chat.rs`: a 200-line Chat Completions client in Still, used for tool-free reviewers (`claims`, `counterpoints`, `reasoning`). `sources` and `citations` stay off for such a server. An upstream request for a generic Chat Completions backend is worth filing. |
| Leaving out the JavaScript engine and SQLite | Both compile even with Code Mode off (the Claude backend depends on Code Mode) | Accept the cost, measured below; if unacceptable, ask upstream for a feature flag. |
| Running on Tokio | Requires its own executor | Dedicated thread with channels, as above. `nanocode-executor` is only a dev-dependency of `nanocode`, so `writer-ai` depends on `nanocode-executor =1.0.0` directly. |
| Research sub-helpers | Nanocode's subagents would work, but cap and budget them separately from Still | Subagents stay off; Still's `delegate_task` tool spawns and awaits a top-level agent. The spike confirmed this works on the executor thread. |
| Building without Nanocode's workspace patches | Cargo ignores a dependency's `[patch]` section | Confirmed: `nanocode =1.0.0` builds from crates.io, unpatched, on Rust 1.97.0. |
| A stable API | One release, no CI upstream, several builder fields `#[doc(hidden)]` | Pin `=1.0.0`, keep every Nanocode call in `harness.rs`, upgrade deliberately. |
| Only Still's tools reach the model | The Claude harness adds Anthropic's `WebSearch` and `WebFetch` to every agent that uses direct tools, even with `without_defaults()`; they would bypass Still's search budget | A `ClaudeToolHooks` hook, installed through `ClaudeHarness::configure`, refuses both. They still appear in the tool list. |
| Still's own system prompt | Claude uses Still's instructions as the system prompt, plus an environment block (working directory, OS version). Pi puts them inside its coding-agent preamble ("You are a coding assistant running inside pi…"); its `custom_prompt` option is hard-coded off | Point the harness workspace at Still's `nanocode/` folder so no document path leaks. Reviewer prompts say plainly what the task is; both local models tested followed them. Worth an upstream request to expose `custom_prompt`. |
| Local models with any name | Pi picks the wire protocol from the model name: names starting `claude`, `gemini` or `gemma` go to Anthropic's or Google's endpoint, so Ollama's `gemma3` fails ("requires a Google endpoint") | Still sends such models through `local_chat.rs` instead of Pi, or the writer gives the model another name in Ollama (`ollama cp`). |
| A clean `cargo audit` | `nanocode-store-sqlite` requires `rusqlite 0.38`, which bundles SQLite 3.53 with advisory RUSTSEC-2026-0459 (medium: reading a crafted database and `-wal` pair can return stale memory). The fix needs `libsqlite3-sys 0.39`, which no lockfile change can reach | Still never opens a SQLite file: durability is `MemoryStore`, so Nanocode's SQLite code is linked but unused. `src-tauri/.cargo/audit.toml` ignores this one advisory with that reason, as Greg approved; ask upstream to move to `rusqlite 0.41`. |

None of these needs a fork. If a future need does, the plan is to raise it upstream and keep the feature off until it lands.

### Phase 4 spike results

The spike is `writer-ai/examples/spike.rs`. Its caller runs on Tokio, as Tauri does; Nanocode runs on `nanocode_executor`'s current-thread runtime on a thread of its own, and the two talk only over `tokio::sync` channels. Tools are `FunctionTool::typed` with `serde` argument types (`deny_unknown_fields`), so `writer-ai` needs neither the `code-mode` feature nor the `#[nanocode::tool]` macro.

| Check | Result |
|---|---|
| Build `nanocode =1.0.0` unmodified | Builds from crates.io with `default-features = false, features = ["codex", "pi"]`. |
| Review turn ending in `submit_review` | Works through Pi with Ollama and LM Studio: the model called `submit_review`, Still's handler got typed arguments, and Nanocode reported token usage. Small models put a sentence label where the quote belongs, which section 8's anchoring rejects as planned. |
| The same turn with Anthropic | Works, through `Ai::start` with Greg's Claude subscription (the Claude Code sign-in) and `claude-haiku-5-5`: Test connection answered, a review came back as one well-anchored card in 1.5 s, and a grammar edit as a correct proposal in 2.3 s. `claude-haiku-4-5` accepts only no thinking, so the harness now picks each model's thinking level from Nanocode's catalog; through the subscription it still fails, because Anthropic refuses the `system` role Nanocode sends for it. |
| A Research run with Anthropic | Works: 6 questions planned and all done in 64 s, 23 notes on real OpenAlex and arXiv sources, 15 of 25 scholarly searches and 19 of 30 page reads spent. Only one note rests on a page Still read; most sources are `doi.org` links, which redirect to the publisher's own site, which `fetch_page` refuses (it follows redirects on the same host only). `fetch_page` now follows a `doi.org` link to the publisher, still checking every address. A second run then grounded 3 of 21 notes on pages Still read instead of 1; many publishers refuse automated readers, so most notes still rest on abstracts. |
| A tool handler spawns and awaits a second agent | Works. `delegate_task` ran on the Nanocode thread, spawned a child agent, awaited its answer, and the parent used it in its reply. |
| Ollama (0.40.22) through Pi's Responses endpoint | Works at `http://127.0.0.1:11434/v1` with `qwen3:1.7b`, except models whose names start `gemma` (above). |
| LM Studio (0.4.31) through Pi's Responses endpoint | Works at `http://127.0.0.1:1234/v1` with `qwen/qwen3-1.7b`. |
| The built crate end to end, through `Ai::start` | With Ollama's `qwen3:1.7b` on the same Mac's CPU, a "Review this" request went through the scheduler, Nanocode and Pi and came back as `feedback` cards in 72 to 163 s, and a Fix grammar request came back as a `proposal` in about 110 s. The first run showed the model inventing a source on a `claims` card, so `submit_review` now keeps only sources the turn actually read. Cards from a model this small are mostly noise; a 7B-or-larger local model or a hosted one is the realistic minimum. |

**What Nanocode costs.** Measured on a 6-core Apple M5 Pro virtual Mac, macOS 27.3, Rust 1.97.0, with the app's release profile (`lto`, `opt-level = "s"`, `strip`). "With Nanocode" links a runtime with the Claude, Codex and Pi harnesses and one typed tool into the app.

| Measure | App today | With Nanocode | Change |
|---|---|---|---|
| Release binary | 4.3 MB | 40.7 MB | +36.5 MB |
| Release binary, gzip -9 (about what a DMG adds) | | 18.7 MB | |
| Clean release build | 58 s | 3 min 57 s | +3 min |
| Clean debug build (what CI's clippy and tests compile) | 20 s | 48 s | +28 s |
| Crates compiled | | +88 (68 of them Nanocode's own) | |

The largest pieces of the binary are the Claude backend (2.7 MB of code), the Codex backend and its client (2.8 MB together), the JavaScript engine `djs_core` (1.3 MB) and Code Mode (0.9 MB), with durability, gates and SQLite after them. Leaving out the `codex` feature, and reaching OpenAI through Pi instead, would save roughly 3 MB at the price of Pi's coding preamble for OpenAI models. GitHub's `macos-15` runner has 3 cores, so CI's clean builds will take about twice the times above; its cache keeps later runs closer to the debug figure.

Greg accepted this cost, Codex included, and the SQLite advisory ignore, on 2026-12-22. `writer-ai` is a member of the app's Cargo workspace; `src-tauri/.cargo/audit.toml` ignores RUSTSEC-2026-0459 with its reason, and CI checks the whole workspace.

## 14. What Still takes from Textus

Textus is large (about 87,000 lines of editor code and 60,000 lines of Rust AI code at commit `e25b701`), and most of it is infrastructure Still doesn't want: Milkdown, a plugin system, multi-window chat, sync, mobile builds, exports and ten languages. Still takes small, self-contained pieces. "Extract" means copy nearly as is; "adapt" means copy and cut down or port off Milkdown; "rewrite" means take the idea only.

| Brief's component | Textus source (at `e25b701`) | Decision | What Still does with it |
|---|---|---|---|
| Document tools | `src/editor/markdown/doc-blocks.ts`, `doc-markdown.ts`; `src-tauri/crates/ai/src/doc_blocks.rs`, `doc_blocks/{sentences,edit,compose}.rs`; `tools/edits.rs` | Adapt | Block ids (FNV-1a over a block's Markdown), sentence labels, `matchTarget`, edit validation. Replace Milkdown's serializer with Still's. Drop picture handling. |
| Margin feedback | `src/panels/ai/margin/review-notes-plugin.ts`, `margin-layout.ts` (`stackCards`); `src/editor/notes/own-notes.ts` | Extract the plugin, layout algorithm and re-finding algorithm; rewrite the React cards | Section 9's placement, mapping, stacking and reopening. |
| Proposed edits | `src/panels/ai/revision/pending-mapping.ts`, `sentence-diff.ts`, `sentence-locate.ts`, `apply-edit.ts`, status table in `proposal-lifecycle.ts` | Adapt the core; rewrite display | Section 12. Leave out streaming animation, revision views, pictures, kept proposals. |
| Research engine | `src-tauri/crates/ai/src/web/{search,fetch,sources,scholar}.rs` | Adapt | Section 10's tools. Cut search services to OpenAlex, arXiv, Brave, Tavily, Exa and SearXNG. Do not take `paper/`. |
| Fact-checker | `crates/ai/src/paper/grounding.rs`; verdict schema from `paper/claims.rs` | Extract `grounding.rs`; adapt the verdicts | Section 10's `check_quote` and the `citations` reviewer. |
| Writing memory | `crates/ai/src/memory.rs`, `memory/select.rs`, file format from `docs/design/ai-concepts.md` | Adapt | Section 11. Leave out project-key migration, the library feature and the automatic memory pass. |
| Preference learning | `src/panels/ai/revision/revision-learning.ts`, `change-kind.ts` | Extract | Section 11. Rewrite the small UI. |
| Ambient timing | `src/panels/ai/writing/grammar-check-plugin.ts` (debounce and staleness), `platform/utils/debounced-task.ts`, `requestRest` | Adapt the pattern | Section 8's trigger. Textus has no ambient review; the reviewers, scheduler and prefilters are new. |
| Writing modes | `src/editor/modes/typewriter-plugin.ts`, `zen-focus-plugin.ts` | Extract, ported off Milkdown | Section 4. |
| Saving without reformatting | `src/editor/markdown/source-preserving.ts`, `save-roundtrip-snippets.ts` | Adapt | Section 4, on markdown-it token line ranges instead of mdast positions. |
| Style checks | `crates/ai/src/rules/` (`mod`, `registry`, `text`, `detect`, `stats`, `shared`, `en`), `rules/data/en-plain-words.csv` | Adapt, English only | `writer-rules`, the optional Style check (section 4). |
| Provider clients | `crates/aicompat` | Not taken | Nanocode replaces it. |
| Research loop | `crates/ai/src/paper/research.rs`, `helper.rs`, `notes.rs`, `delegate.rs`, `budget.rs`, `sources.rs`, `prompts/research.md`, `research_tests.rs` | Adapt, onto Nanocode | Section 10's Research command. Textus's agent loop and `ToolRegistry` become Nanocode agents and Still's typed tools. |
| Rest of the paper pipeline | `paper/genre.rs`, `outline.rs`, `draft*.rs`, `figures.rs`, `review.rs`, `finish.rs` | Not taken | It writes the paper itself; the AI would be the author. |
| Agent loop, chat panel, skills, MCP, plugins | `crates/ai/src/agent/`, `src/panels/ai/chat/`, `skills/`, `mcp/`, `crates/plugins` | Not taken | Out of scope by the brief. |
| Key storage | `crates/ai/src/auth/keys.rs` (a 0600 JSON file) | Taken, rewritten | Still keeps the same kind of file (section 13), after the Keychain prompted on every update. |

Every file that starts from Textus code keeps a header naming its source and carrying the MIT notice (section 16).

### Why Still doesn't take Textus's agent pipeline whole

Textus's AI is one pipeline: its own provider layer (`aicompat`), its own agent loop (`run_agent_loop`), the tools, and the proposal path into the editor. Still takes the parts that make it powerful for writing (the tools, block anchoring, edit validation, grounding, memory selection, the learning rules and the margin) and runs them on Nanocode instead of Textus's loop, as the brief asks. Keeping Textus's loop as well would mean two agent harnesses and two provider layers in one app.

The research/paper pipeline is the most impressive part. Its first stage, the research loop, is taken and runs on Nanocode as the Research command (section 10). Its later stages write a 5,000 to 10,000 character paper from a topic and insert it into the document. That makes the AI the author, against Still's first principle, so they are left out.

## 15. Dependencies

Each dependency below has a reason Still can't reasonably do without it. Versions are the current releases on 2026-12-22 and are pinned exactly: `npm install --save-exact` (so `package.json` has no `^`) and `=x.y.z` in `Cargo.toml`. Both lockfiles are committed. Re-check versions and advisories on the day the build starts.

### Frontend, shipped

| Package | Version | Why |
|---|---|---|
| `react`, `react-dom` | 19.3.1 | Brief's stack; renders the chrome, sidebar, settings and margin. |
| `@tauri-apps/api` | 2.13.0 | `invoke` and events between the webview and Rust. |
| `prosemirror-model`, `-state`, `-view`, `-transform` | 1.26.0, 1.4.4, 1.45.0, 1.13.1 | The editor engine. |
| `prosemirror-commands`, `-keymap`, `-history`, `-inputrules`, `-schema-list` | 1.7.3, 1.2.3, 1.5.3, 1.7.0, 1.6.1 | Standard editing commands, key bindings, undo, Markdown shortcuts and list behavior. Writing these again would mean re-solving problems ProseMirror's author already solved. |
| `prosemirror-markdown` | 1.14.3 | Markdown parser and serializer for ProseMirror documents. |
| `markdown-it` | 15.2.0 | The Markdown parser `prosemirror-markdown` uses. Brings six small packages (`argparse`, `entities`, `linkify-it`, `mdurl`, `punycode.js`, `uc.micro`). |

ProseMirror brings three tiny packages of its own (`orderedmap`, `rope-sequence`, `w3c-keyname`). With `react-dom`'s `scheduler`, that makes 25 runtime packages in total.

### Frontend, build and test only

| Package | Version | Why |
|---|---|---|
| `typescript` | 7.1.2 | Type checking. |
| `vite`, `@vitejs/plugin-react` | 8.4.5, 6.4.0 | Dev server and production bundle; what Tauri's React template uses. |
| `tailwindcss`, `@tailwindcss/vite` | 4.3.5 | Brief's stack; styles for the chrome. The editor's typography is plain CSS in `editor.css`, because it is tuned by hand. |
| `vitest` | 5.1.2 | Unit and round-trip tests; shares Vite's config. |
| `happy-dom` | 21.0.4 | A DOM for tests of input rules and key bindings, which need an `EditorView`. Chosen over jsdom for its far smaller dependency tree. |
| `@tauri-apps/cli` | 2.13.1 | Builds and bundles the app. |
| `@types/react`, `@types/react-dom`, `@types/markdown-it` | 19.3.4, 19.3.0, 14.2.0 | Types. |

Not used, deliberately: a state library (React state and one small store per window are enough), a router, a component kit, an icon set (the few icons are inline SVG), ESLint and Prettier (TypeScript's strict mode and `cargo fmt` are the checks; add a formatter later if Greg wants one), and Tauri's JavaScript plugin packages (dialogs are opened from Rust).

### Rust, the `writer` app crate

| Crate | Version | Why |
|---|---|---|
| `tauri` (feature `protocol-asset`), `tauri-build` | 2.13.1, 2.8.1 | Brief's stack. `protocol-asset` serves images from the writer's folders to the webview. |
| `tauri-plugin-dialog` | 2.9.0 | Native open and save panels. |
| `serde` (derive), `serde_json` | 1.0.230, 1.0.157 | Commands, settings, feedback files. Already in Tauri's tree. |
| `tokio` (`fs`, `sync`, `time`) | 1.55.0 | Async file work and channels. Already in Tauri's tree. |
| `notify` | 9.0.1 | Watching open files and the library through FSEvents, or inotify on Linux. |
| `security-framework` | 3.7.0 | Reads keys that 0.2.5 and earlier kept in the Keychain, once (section 13). Chosen over `keyring`, which wraps it and adds cross-platform code Still doesn't need. |
| `objc2-foundation` (`NSFileManager`, `NSURL`, `NSUserDefaults`) | 0.3.2 | Move to Trash with the system's own call, and turn on WebKit's spell check as you type, which is off by default in apps. Already in Tauri's tree through `wry`. |
| `objc2-app-kit` (`NSWindow`, `NSButton`) | 0.3.2 | Hiding the traffic lights until the tab bar reveals (section 6). Already in Tauri's tree through `wry`. |
| `tauri-plugin-updater` | 2.14.1 | Opt-in updates (section 6). Greg chose to include it. Driven from Rust, so no JavaScript package. |

On Linux, in place of the three Mac crates above:

| Crate | Version | Why |
|---|---|---|
| `webkit2gtk` | 3.1.0 | Turning on WebKitGTK's spell check and choosing its language. Already in Tauri's tree through `wry`. |
| `gio` | 0.22.11 | Move to Trash with the system's own call. Already in Tauri's tree through GTK. |
| `dbus-secret-service` (no default features) | 4.2.1 | Reads keys that 0.2.5 and earlier kept in the Linux desktop keyring, once (section 13). Chosen over `keyring`, which wraps it and adds code for other systems, and over the `zbus`-based crates, which would add an async D-Bus stack; this one uses `dbus`, already in Tauri's tree through `tao`, and adds only itself. Without its crypto features it brings no cryptography crates. |

Opening links in the browser uses `/usr/bin/open`, or `xdg-open` on Linux, through `std::process::Command`, so Still needs no opener plugin.

### Rust, `writer-ai`

| Crate | Version | Why |
|---|---|---|
| `nanocode` (`default-features = false`, features `codex`, `pi`) | 1.0.0 | Brief's agent harness. About 76 of its own crates plus a JavaScript engine and SQLite (section 13). |
| `nanocode-executor` | 1.0.0 | Nanocode's own async runtime, which `harness.rs` runs on its dedicated thread. `nanocode` lists it only as a dev-dependency, so Still names it. |
| `nanocode-tls` | 1.0.0 | Installs Nanocode's rustls crypto provider before Still builds its own HTTP clients, so both use one TLS stack. Already in Nanocode's tree. |
| `reqwest` (`rustls-no-provider`, `json`, `query`, no defaults) | 0.13.5 | Web search, page fetches and the Chat Completions fallback. Nanocode's own HTTP client is not public API. Already in the tree through `tauri-plugin-updater`; `query` adds `serde_urlencoded`. The `rustls` feature is avoided because it brings `aws-lc-rs`, a C library built with CMake. |
| `dom_query` | 0.30.1 | Readable text from fetched HTML. Built on `html5ever`, which Tauri's tree already contains. |
| `regex` | 1.13.2 | Prefilter triggers and grounding's number matching. Already in Tauri's tree. |
| `unicode-segmentation` | 1.14.0 | Sentence boundaries that match the ones the frontend labels. |
| `serde`, `serde_json`, `tokio` (`sync`, `rt`, `time`, `net`, `macros`) | as above | The scheduler, research runs and web tools run on the app's Tokio runtime. |

### Rust, `writer-rules`

`regex` and `unicode-segmentation`, as above, and on macOS (Linux has no tagger and needs nothing more):

| Crate | Version | Why |
|---|---|---|
| `objc2-natural-language` (`NLTagger`, `NLTagScheme`, `NLTokenizer`, `NLLanguage`) | 0.3.2 | Bindings to Apple's NaturalLanguage framework, which tags parts of speech for Syntax Highlight. Chosen over a Rust tagger with a bundled lexicon (megabytes of data, no context) and over `nlprule` (tens of megabytes of rules, unmaintained): the model ships with macOS, so the crate is generated bindings only. Same family and version as the objc2 crates already in Tauri's tree. |
| `objc2`, `objc2-foundation` (`NSString`, `NSArray`, `NSRange`, `NSValue`) | 0.6.5, 0.3.2 | Calling the tagger. Already in Tauri's tree. |

### Fonts

IBM Plex Mono, Sans and Serif (regular, italic, bold, bold italic) as `woff2` files in `src/styles/fonts/`, downloaded once from IBM's release and committed with their license. They are not an npm dependency.

### Keeping dependencies honest

- CI runs `npm audit --audit-level=moderate` and `cargo audit` (installed at a pinned version) on every push and weekly, and fails on any advisory.
- Adding a dependency means adding a row to this section with its reason in the same pull request.
- Upgrades happen together once a month or for an advisory, never as a side effect of other work.

## 16. Licensing and attribution

- **Still** is licensed under Apache-2.0: `LICENSE` holds the full text and `NOTICE` names the copyright holder and lists the third-party code included.
- **Code from Textus** is MIT. Every Rust or TypeScript file that starts from Textus code begins with:

  ```
  // Adapted from Textus (https://github.com/CatVinci-Studio/Textus), <original path>, commit e25b701.
  // Copyright (c) 2026 CatVinci Studio and the Textus contributors. MIT License; see THIRD_PARTY_NOTICES.md.
  ```

  `THIRD_PARTY_NOTICES.md` holds Textus's full MIT license text and the list of adapted files, and `NOTICE` points to it. Apache-2.0 and MIT are compatible in this direction; the MIT notice just has to travel with the code.
- **Textus's name and logo** are covered by its `TRADEMARKS.md` and are not used anywhere in Still's interface or assets.
- **Data files**: `en-plain-words.csv` is public domain (plainlanguage.gov); its origin is noted. Textus's skill packs carry other licenses (OGL, CC BY, W3C) and are not copied.
- **Nanocode** is a dependency under MIT or Apache-2.0; nothing is copied.
- **IBM Plex** is under the SIL Open Font License 1.1; `OFL.txt` ships next to the font files and is listed in `THIRD_PARTY_NOTICES.md`.
- **Dependency licenses**: the About tab lists every bundled npm and Rust dependency's license, generated at build time by a small script over `package-lock.json` and `cargo metadata` (`scripts/licenses.mjs`, run by `npm run build`, writes `dist/licenses.json`; without `cargo` it leaves the Rust crates out with a warning, except in CI, where it fails).

## 17. Quality, testing and performance

### Tests that stay in the repository

- **Markdown round trip** (`src/editor/fixtures/`, vitest): about 60 fixture files covering CommonMark constructs, GFM tables and task lists, front matter, footnotes, HTML blocks, setext headings, both emphasis spellings, CRLF line endings, and files without a trailing newline. For each fixture: open and save without edits gives identical bytes; editing one block changes only that block's lines; saving twice gives the same result as saving once. Textus's `save-roundtrip-snippets.ts` seeds the set.
- **Editor behavior** (vitest with happy-dom): each input rule, Backspace undoing it, list Enter and Tab behavior, and the key bindings in section 4.
- **Anchoring** (vitest and cargo test): block ids match between TypeScript and Rust for the same Markdown (a shared fixture file both sides read); cards and proposals follow their text through inserts before, inside and after them; re-finding a card picks the right one of two identical quotes.
- **Files** (cargo test): atomic save, conflict detection, free-name selection, moving feedback with a rename.
- **Scheduler** (cargo test with a scripted `ReviewModel`): dedupe, supersede, prefilter, hourly and daily limits, backoff, and that cancelled work never produces an event.
- **Grounding and style rules**: Textus's own tests for the extracted Rust files come with them.

### Performance budgets

Measured on the slowest supported Mac (an Intel MacBook Air from 2020 or similar) with a 100,000-word document:

| Measure | Budget |
|---|---|
| Keystroke handling in ProseMirror | under 8 ms at the 95th percentile |
| Opening the document | under 500 ms to first paint |
| Autosave | off the main thread except building the Markdown string, which must take under 20 ms |
| CPU with the app idle and AI off | near 0% (no timers left running) |
| Main-thread work caused by an AI event | under 4 ms per event |

A development-only overlay (⌘⌥⇧P) shows keystroke timings, so the budgets can be checked by hand; Still does not add a browser automation tool to measure them.

### CI

GitHub Actions on a GitHub-hosted Linux runner, on every push: `tsc --noEmit`, `vitest run`, the frontend build, `cargo fmt --check`, the two audits, `cargo clippy -- -D warnings` and `cargo test` for the whole workspace, the app crate included, and a debug build of the Linux .deb. The app crate's steps run last, because they need the WebKitGTK and libdbus headers on the runner: the job installs them when it has passwordless sudo, and otherwise fails there with the command to install them once, after every other check has run. There is no macOS runner, so CI builds none of the Mac-only code (AppKit, NaturalLanguage, the Keychain move) and no app bundle. Before pushing Rust or Tauri changes, run on a Mac: `cargo clippy --workspace --all-targets --locked -- -D warnings`, `cargo test --workspace --locked` and `npm run tauri build -- --debug --bundles app`.

Releases take four scripts; no workflow runs on tags. The Mac build runs on any Mac with Apple silicon, such as an Amp Mac satellite, and the Linux build on a GitHub-hosted runner, started by hand as the **Linux release** workflow (`.github/workflows/linux-release.yml`, `gh workflow run linux-release.yml -f tag=vX.Y.Z`), which runs `release/build-release.sh` there with a token that may write releases. It never runs on a tag and signs nothing. Any other x86_64 Linux machine with the CI libraries and 8 GB of memory can run the script by hand. Only the signatures need Greg: the updater key, the Developer ID certificate and the notarization password never leave his computer.

1. Set the same version in `tauri.conf.json`, `package.json` and `Cargo.toml` (and the `writer` entry in `Cargo.lock` and `package-lock.json`), run the Mac checks above and push to main.
2. `release/tag-release.sh vX.Y.Z` refuses a tag that isn't `v` plus the version in all five places, a working tree with changes, and a HEAD that isn't `origin/main`. It then tags HEAD and pushes the tag.
3. `release/build-release.sh vX.Y.Z`, run once on a Mac with Apple silicon and once on x86_64 Linux, in either order, at the tagged commit. It refuses a working tree with changes, a version that isn't the tag's, and a tag whose release is already published. It runs `npm ci`, then builds:
   - On the Mac, `npm run tauri build -- --config '{"bundle":{"createUpdaterArtifacts":true}}'` with a throwaway key (Tauri makes the update archive only with one), dropping that signature. It stages the DMG and `Still_<version>_aarch64.app.tar.gz`.
   - On Linux, `npm run tauri build -- --bundles deb,appimage`, with no key: the updater installs the AppImage and the .deb as they are, so they are also the update files. It stages `Still_<version>_amd64.AppImage` and `Still_<version>_amd64.deb`, and refuses to start without the WebKitGTK and libdbus headers. The release profile's LTO link needs more than 4 GB of memory, so a small orb runs out; the script warns below 8 GB.

   The first build creates the draft release with notes for both systems; the second adds its files to it. A draft serves nobody.
4. `release/sign-release.sh vX.Y.Z`, on Greg's Mac, fetches the tag and refuses unless it is on main and names the version in its `tauri.conf.json`, the release is still a draft, the draft has the Mac archive, the AppImage and the .deb, the archive holds a `Still.app` of that version, the .deb's control file names that version for amd64, and the AppImage is an AppImage. `--mac-only` publishes a draft without the Linux files. It then runs `release/notarize-mac.sh` on the Mac archive and the DMG (below), signs each update file with `tauri signer sign` and the updater key read from 1Password, refuses unless every signature comes from the key in the tag's `tauri.conf.json`, uploads the notarized archive and DMG, the `.sig` files and `latest.json`, and publishes the draft as the latest release. It needs `gh` and the 1Password CLI (`op`), both signed in, Node, Xcode's command line tools, and the certificate and password below. The signatures vouch for what the build machines made: the script checks versions, not binaries, and checks the AppImage only by its name and format.

`latest.json` is `{"version", "notes", "pub_date", "platforms": {"darwin-aarch64": {"signature", "url"}, "darwin-aarch64-app": (the same), "linux-x86_64-appimage": {…}, "linux-x86_64-deb": {…}}}`, where `signature` is the contents of a file's `.sig` and `url` is its download URL in the release. The updater looks for `{os}-{arch}-{installer}` first, then `{os}-{arch}`, so each Linux install finds its own file. There is no plain `linux-x86_64` entry on purpose: a .deb install falling back to it would download an AppImage it can't install. The .deb's updates install through `pkexec dpkg -i` and ask for an administrator password; the AppImage replaces itself without one.

The build machines sign the app ad-hoc (`"signingIdentity": "-"`); the Apple signature is added on Greg's Mac, because his certificate's private key stays in his Keychain. `release/notarize-mac.sh` unpacks `Still.app` from the update archive, signs it with his **Developer ID Application** certificate (team `UHHCW7MJCV`) under the hardened runtime with a secure timestamp, has Apple notarize it with `notarytool`, staples the ticket and packs the archive again. It then swaps that app into Tauri's DMG, which keeps the DMG's window layout and puts the same app in both files, signs the DMG and notarizes and staples it too. Each step is checked with `codesign --verify --strict` and `spctl`. Still needs no entitlements under the hardened runtime: WKWebView runs JavaScript in its own process. `--check` checks the certificate and the password without signing anything; `sign-release.sh` runs it first, so a missing certificate stops a release before anything is downloaded.

The certificate is found in the login Keychain by its name, "Developer ID Application: … (UHHCW7MJCV)"; with more than one, `STILL_SIGNING_IDENTITY` names the hash to use. Notarization signs in with the `notarytool` Keychain profile `still-notary` (`STILL_NOTARY_PROFILE`), which holds Greg's Apple ID and an app-specific password, saved once with `xcrun notarytool store-credentials still-notary --apple-id … --team-id UHHCW7MJCV`. A Developer ID certificate lasts five years; releases signed and notarized before it expires keep opening after it does, and a new certificate needs no change to the app or the updater.

So a downloaded DMG opens without **Open Anyway**. Updates the app installs itself arrive without the quarantine flag and were never checked by Gatekeeper; the Developer ID signature changes nothing for them, and the updater still accepts an archive only with the updater key's signature. Releases up to 0.2.6 were ad-hoc signed, so their first launch needed **Open Anyway** in System Settings › Privacy & Security; updating from one of them installs a signed app like any other update. From the first signed release on, the app's identity is the team ID rather than each build's code hash, so permissions macOS remembers for Still, such as access to a folder, carry over from one update to the next.

## 18. Roadmap

Each phase ends with something Greg can use, and with its checks passing. AI work starts only after phase 3's exit test.

### Phase 0: Foundations

Tauri 2 app with React, TypeScript, Tailwind and Vite; the repository layout in section 3; `LICENSE`, `NOTICE`, `THIRD_PARTY_NOTICES.md`; exact versions and lockfiles; CI with audits; IBM Plex fonts; app icon placeholder; bundle id and name settled (section 19).

**Done when** a signed debug build opens an empty, styled window on macOS 13 and CI is green.

### Phase 1: The editor

Schema, Markdown in and out, source-preserving save, input rules, keys, undo, links and the link popover, images, task lists, `source_block`, heading markers, the status line. Opening documents from the library, autosave, atomic writes, external-change handling, one window per document, restoring windows on launch.

**Done when** the round-trip tests pass, a set of Greg's own Markdown files opens and saves without changing a byte, and the keystroke budget holds.

### Phase 2: Library

First launch creating `~/Still`, the sidebar, naming from the first line, move, Trash, Import, moving the library, library search, the rename-following watcher, Settings window (Writing and Library tabs), the menu bar.

**Done when** Greg can manage a folder of drafts entirely from Still.

### Phase 3: The writing experience

Focus mode (sentence and paragraph), typewriter mode, themes, text size and line width, smart punctuation, the Style check, Syntax Highlight and readability, chrome that fades while typing, accessibility labels and VoiceOver for the chrome, the performance overlay, print.

**Done when** Greg has written with Still for a week with AI off and his list of annoyances is fixed. This is the gate for AI work.

### Phase 4: AI foundation

1. **Nanocode spike first:** build `writer-ai` with `nanocode =1.0.0` unpatched, run one Anthropic review turn with `submit_review` on the dedicated thread, check that a tool handler can spawn and await a second agent on that thread (the Research command's `delegate_task` needs this), check whether Ollama and LM Studio work through Pi's Responses endpoint, and measure binary size and clean build time. Write the results into section 13 and decide with Greg whether the cost is acceptable before continuing.
2. Settings › AI: providers, key storage, Test connection, model choice, the master switch, per-reviewer switches.
3. The margin, cards, the notes plugin, feedback files and reopening.
4. One reviewer, `claims`, run on demand only ("Review this paragraph", ⌘⇧R).

**Done when** Greg can add an API key, review a paragraph on demand, and see cards that follow the text and survive a relaunch.

### Phase 5: Ambient review and research

The ambient trigger, the scheduler with dedupe, prefilters, budgets and backoff, the remaining four reviewers, the web tools, grounding, the `citations` flow, the Chat Completions fallback for local servers, the status dot.

**Done when** an hour of normal writing with every reviewer on produces cards Greg finds worth reading more often than not, stays within the default budget, and never slows typing.

### Phase 6: Memory and learning

Memory files, the Memory settings tab, memory selection in prompts, the decision log, threshold adjustment, "Stop flagging this kind of thing?".

**Done when** dismissing one kind of comment repeatedly visibly reduces it, and Greg can see and edit everything the AI remembers.

### Phase 7: Proposed edits

The ⌘J prompt with presets, "Show edit" on cards, proposal display, per-sentence decisions, Accept as one undo step, change-kind learning, subscription sign-in.

**Done when** every AI change to the text has passed through an explicit Accept, and undo restores both text and proposal.

### Phase 8: Research

The Research command: plan, parallel researchers, `add_note` with grounding, `delegate_task`, the shared source book and budget, the research panel, saved dossiers, Insert citation through proposals, and the ported research tests.

**Done when** a question about one of Greg's drafts returns a dossier in which every quote is found in its source, and cancelling stops every agent in the run.

### Phase 9: Release

Signing and notarization, DMG, the opt-in updater and its signing key, a short README with screenshots, a privacy note explaining what is sent to which provider and when.

## 19. Risks and open questions

### Risks

- **Nanocode's weight and youth.** It compiles a JavaScript engine and SQLite Still doesn't use, runs on its own executor, has had one release and no upstream CI. The phase 4 spike measures the cost before anything depends on it; every call stays in one file so an upgrade or a change of approach touches only that file.
- **Local models.** Whether Ollama and LM Studio work through Nanocode's Pi backend is untested. The Chat Completions fallback keeps the tool-free reviewers working either way.
- **Ambient review being noisy or costly.** Prefilters, dedupe, confidence thresholds, per-block caps and budgets all aim at this, but the real test is use. The defaults in section 8 are starting points to tune during phase 5.
- **Markdown fidelity.** Source preservation protects untouched blocks; edited blocks are written in house style, and unusual Markdown in an edited block may be normalized. The round-trip corpus is the guard.
- **Subscription sign-in.** Using ChatGPT or Claude subscriptions from a third-party app may break or be restricted by the providers at any time. Settings warns about this when the writer picks a subscription.

### Decisions Greg settled

- **Name:** "Still", bundle id `com.gregthegreek.still`, renamed from Writer after 0.1.1. The new bundle id starts with fresh settings, app data and Keychain items; Writer 0.1.x data was not migrated.
- **Library:** Still's own folder, `~/Still` by default, instead of the writer's whole filesystem (section 5).
- **Updates:** Tauri's updater is included, off until the writer turns it on (section 6).
- **Search:** OpenAlex and arXiv by default, needing no key; general web search is opt-in.
- **Renames outside Still:** not expected, since the library is Still's folder; the watcher follows them when it can (section 9).

- **Research:** Textus's research loop is taken and runs on Nanocode as the Research command (section 10, phase 8).

## Proposal: a `still` CLI and MCP server

Status: proposed, not accepted. Nothing here is built, and section 1 still says Still has no extensions. This proposal adds no plugin system. It lets the writer's own scripts and agents reach Still from outside, through a command-line tool and an MCP server, and every change they suggest to a document still waits for the writer's Accept.

The model is Rex, Superlogical's terminal, which became easy to build on through four things: a CLI whose commands print stable IDs with `--json`, a live `rex events` stream, a protocol programs use to report their status, and community MCP servers that are thin wrappers over the CLI with an allowlist of verbs. Still needs the first, second and fourth, adapted to documents.

### Why now

The library is plain Markdown in `~/Still`, so any agent can already read and rewrite those files directly, and the watcher (section 5) quietly picks up the change. A CLI and MCP server give agents a better path: they read through Still, and they suggest changes as margin notes or proposals instead of writing the file.

### Ranked by value to a writer

1. **The `still` CLI.** Commands: `still open <path>`, `still new [--title T] [--from -]`, `still capture "text" [--to Inbox.md]` (appends a line to a capture document), `still ls [folder]`, `still search <query>`, `still read <path>` and `still outline <path>`. Every command takes `--json`; reading commands print paths relative to the library. It gives quick capture from Raycast, Shortcuts, a hotkey or the shell, and conflicts with no principle.
2. **A local MCP server, `still mcp`.** A stdio server built on the same requests as the CLI. Reading tools: `list_documents`, `read_document`, `search`, `outline`. Writing tools: `add_margin_note` and `propose_edit` only. It lets Claude Code, Claude Desktop or Codex review a draft into Still's margin, using the writer's own agent and subscription.
3. **`still events --json`.** One JSON object per line for document saved, created, moved or trashed, note accepted or dismissed, proposal accepted or rejected, and research finished. Writers can script a git commit on save, a publish step or a backup without Still adding a feature for each.
4. **Notes and proposals that name their source.** A card or proposal from outside shows where it came from ("from Claude Code"), the way Rex shows each program's status. Settings › AI lists every source that has written to the margin, with a switch to block it, so the margin stays quiet and the writer can trust it.

### How it works

- **One path into the app.** The app listens on a Unix socket in its data folder (`still.sock`, mode 0600, owned by the writer). The CLI is a small Rust binary bundled in `Still.app/Contents/MacOS/still`; Still › Install Command Line Tool… links it into `/usr/local/bin`, as VS Code does. If Still isn't running, the CLI launches it with `open -b` and waits for the socket.
- **Reuse, don't duplicate.** Each socket request calls the same Rust code as the existing Tauri commands (`files.rs`, `library.rs`), with the same rule that refuses any path outside the library. Opening a document goes through the existing open-request queue (section 6).
- **`capture` and `new` write files**, which is what the writer asked for by running them. Neither can change an existing document's text, except that `capture` appends to the capture document it names.
- **Margin notes from outside** use the anchoring cards already use when a document reopens (quote with text before and after, section 9), stored in the same `feedback/<hash>.json` with a `source` field. A note whose quote can't be found is refused with an error the agent can fix.
- **Proposals from outside** name their target by quote rather than block id, since block ids exist only inside an open editor. They are validated in Rust like `propose_edit` (section 12) and kept in `proposals/<hash>.json` until the writer decides, because they can arrive while the document is closed. They show with the usual decorations and Accept bar when the document opens. Accept is the only way their text reaches the file.
- **Agents get the guide from the tool.** `still mcp` serves a `guide` tool that returns the CLI's own help, as rex-mcp does, so prompts and the CLI can't drift apart.
- **Off by default.** Settings › Library gets one switch, "Allow scripts and agents to use Still". With it off, the socket doesn't exist.

### What it must not do

- **No tool writes to a document directly.** An `edit_document` or `replace_text` tool would break the rule that the AI never changes a document without the writer's approval.
- **No network transport.** No HTTP mode, OAuth or tunnel like rex-mcp-bridge. Remote access would need accounts and break local-first.
- **No scripting or plugin layer.** A Lua-style config or reviewer plugins would reopen the no-extensions decision and add settings and chrome.
- **Nothing that interrupts typing.** Notes and proposals from outside arrive like ambient cards: quietly, in the margin, faded while the writer types.

### Effort

About one to two weeks for the CLI and MCP server, mostly the socket server and the stored proposal queue, since file access and anchoring already exist. The event stream and source labels take a few days each after that. The CLI can come any time after phase 2; the MCP writing tools need phase 7's proposal flow.

### Open questions

- Should the switch also allow reading only, so an agent can read the library but never add notes?
- Does `capture` need a fixed capture document, or does it take any path?
- On Linux the app's own binary is already `still`, and it already listens on a socket in `$XDG_RUNTIME_DIR` for later launches (section 6). Should the CLI be subcommands of that binary on Linux, and should the CLI's socket be that one?

## 20. Practice

Practice gives the writer one small exercise when they sit down to write. It is hidden until the writer opens it from the **Practice** row at the bottom of the library sidebar, from **Practice…** on an exercise card, or with View › Practice (⌘⇧P), which closes it again and shows a checkmark while it is open, and its code (`src/practice/`) is a lazy-loaded chunk, like `src/review/`. Greg asked for it as an experiment on 2026-12-26; this is v1.

### What the writer does

1. **Choose a course.** By default the panel opens over the right side. Practice, Research and review activity are mutually exclusive regardless of side. Its inside edge drags to resize it (double-click resets it; arrow keys work when the edge has focus). In Still each window keeps its own width in `windows.json` (`practiceWidth`). A named workspace has its own width; dragging there is temporary. During customization use the width slider instead. It offers the bundled seven-session course, *The Crossing Book* (`src/practice/crossing-book.md`), or **Import a Markdown file…**.
2. **Preview.** The panel shows the plan's title, the first exercise in full, the other session titles and which earlier session each builds on. **Accept plan** saves it; **Discard** drops it. Accepting while a plan is active asks first, inline, and drafts stay.
3. **Write.** **Start** creates an empty document at `Practice/<plan title>/NN <session title>.md` in the library, opens it in a tab and closes the panel. The exercise shows in a card above the page, outside the editor and the file, with what to look for under it: the session's **Focus** and its question, or the question alone as **Look for** when the course gives no focus, and the takeaway pinned in an earlier session, if there is one. It stays there while the writer types (Greg's call on 2026-12-27, kept over the revised spec's "fade as typing begins"). **Hide** on the card folds it into one quiet line, which fades while the writer types and offers **Show exercise** and **Practice…**; **Show exercise** in the panel unfolds it too. The card shows on any open draft of the active plan, found through `practice.json`, so it follows renames; a completed session's card starts folded. **Practice…** on the card, folded or not, opens the panel. Folding is remembered per window until it closes. The window asks for the active practice only once Practice opens or a tab shows a page in the library's Practice folder.
4. **Review.** The panel shows the unfinished session's question; **Review** opens the review view: the focus, the question, and **Get feedback** on the draft's **Selection** or **Full draft**, which comes back as a short write-up, or the writer reviews it themselves. The view ends with **Pin a takeaway**, **Back to the text** and **Mark complete**. No grade, no word count. Feedback is described under "Feedback" below.
5. **Come back.** The panel offers the unfinished session (**Resume**) or the next one not complete (**Start**). A session that revisits an earlier one shows **Open “<title>” in another tab**, on the card and in the panel; nothing opens an earlier draft without that click. Nothing is ever overdue, and there are no reminders or streaks.

### The plan

Both import paths produce the same structure, checked by `validatePlan` in `src/practice/plan.ts` before any preview, and again by `Plan::validate` in Rust before it is saved:

```ts
type Plan = { title: string; sessions: { title: string; exercise: string; focus?: string; reflection: string; revisit?: number }[] }
```

1 to 30 sessions, non-empty one-line titles, non-empty exercises and questions, no unknown fields, `revisit` an earlier session number, and at most 64 KiB in all. A plan that fails leaves the active plan unchanged. Course text is shown as React text, never as HTML or Markdown.

**A finished plan** in Markdown, which imports with AI off: one `#` title; one `##` heading per session; an optional `Revisit N` line directly under a heading; the exercise; an optional paragraph beginning `**Focus**`, the skill and review criterion, at most one per session; and a last paragraph beginning `**Look back**`, which is the question. Without a focus, the question is the criterion. Text before the first `##` is an introduction and is skipped; headings inside code fences are text. A file that doesn't parse shows the errors and a format example. **Export plan…** writes the active plan in this format, focus included (after the exercise, before Look back), through a Save panel, without drafts, reviews, the pinned takeaway or progress, and it reads back unchanged. Every session of *The Crossing Book* has a focus.

**Writing your own course.** Under the import button, the choose view offers **Save template…**, which writes `docs/practice/template.md` (a three-session course whose skipped introduction lists the format rules) through the same Save panel, and **Copy AI prompt**, which copies `docs/practice/prompt.md`, a prompt for any chatbot that turns the writer's idea or method into a course in this format, answered in one code block. The app bundles both files; they live in `docs/` so the website can link them. A test checks that the template and the prompt's example import.

### Adapt

With AI on and an on-demand model chosen, the preview offers a preferences field ("Morytania, political intrigue, 15 minutes") and **Adapt**, which sends them at once (Greg's call on 2026-12-27: no second confirmation, kept over the revised spec's preview before sending). A line under the button names the provider and model and the course's length, and says nothing else goes. `practice_adapt` makes one `ReviewTurn` with no tools, the instructions in `src-tauri/src/practice-adapt.md`, and a prompt holding only the course and preferences in tags; no drafts, memory, writing history or keys. The model answers with JSON `{warnings, plan}`; the frontend validates it like an import, and shows the warnings, capped at 10 short sentences, as advice above the preview. Rust refuses Adapt while AI is off in Settings and for a course imported from a library page with AI off. Nothing changes until **Adapt**: Enter in the field adapts too, and **Accept plan** with preferences that were never sent asks first whether to accept the plan as shown. With AI off, or without an on-demand model, the field is hidden and the section says what it needs. Once accepted, an adapted plan is a plan like any other and works offline.

### Feedback

With AI on, an on-demand model chosen and AI on for the draft's page, the review view offers **Get feedback** on the draft's selection or the whole draft (`src/practice/SessionReview.tsx`). Feedback is its own opt-in, `practice.feedback` in settings, off by default and turned on from the review view; it is separate from Adapt. Like Adapt, one click sends (Greg's call on 2026-12-27, over the revised spec's preview before each request); a line under the buttons names the provider and model and says what goes and that nothing else does. The prompt holds only the session's exercise, focus and question and the chosen text, between tags; no other session, draft, memory or writing history. `practice_feedback` sends it as one `ReviewTurn` with no tools and the instructions in `src-tauri/src/practice-review.md`.

**The answer is a teacher's write-up** (Greg's call on 2026-12-28, replacing the revised spec's "at most one Keep and one Try note", which he found too thin next to what a chatbot gave him for the same draft). It follows, in order: a `summary` of how the text did on the session's skill; **What works**, two to four points; **What to improve**, two to four points; **Your Look back question**, the model's own answer as one chosen line and why; and **For your next session**, one piece of advice. Each point has a one-sentence headline, up to three quoted lines (or none, for a point about the whole text), why, and for something to improve, a habit or experiment to **Try**. The prompt keeps the session's focus as the measure, allows one or two points outside it that change how the scene reads (such as tense), and rules out spelling and punctuation, scores, rewrites and new sentences written for the writer.

The answer is untrusted: `readReview` in `src/practice/review.ts` reads one JSON object with only `summary`, `works`, `improve`, `lookBack`, `next` and `missing`, refusing any other top-level field (a `score`, say), and points with only `point`, `quotes`, `why` and, in `improve`, `try`. At most five points a list and three quotes a point are kept. Each quote is found in the text that was sent by `findQuote`, which forgives only changed quotation marks, dashes and spacing, a leading or trailing ellipsis, wrapping quotation marks and a final punctuation mark (dialogue quoted as `"Foggy as always."` for `Foggy as always,`), and stores the words as the text has them. A quote that isn't there is dropped, a point whose every quote is dropped goes with them, and a Look back answer with an invented line goes; the panel says how many parts it left out. Markdown emphasis is taken out and everything shows as plain React text. A failed request or an unusable answer shows a message and changes nothing.

The write-up shows in the review view only. A quoted line that occurs once in the text, within one paragraph, is a button that selects it in the draft (opening the draft if needed); other quotes are shown but not clickable. **Pin…** beside each Try and beside the advice for the next session starts a takeaway from it. The write-up fades as **Stale** once the reviewed excerpt is no longer in the text. Practice feedback no longer puts cards in the margin (v0.2.7 did): eight or more notes there would crowd the page, and none of it reaches the feedback store, Helpful, Show edit or preference learning. The margin still steps aside while the Practice panel is open.

**Compare revision** asks the same question of the excerpt the last review was about (from `practice.json`, never from the window) and the writer's current selection or draft, with `practice-compare.md`, and gets the same richer treatment: a summary, up to three points each under **Clearer**, **Lost** and **Still open**, and a next step. `readComparison` checks quotes in Clearer and Still open against the revision and quotes in Lost against the reviewed excerpt (shown, never clickable, since the draft no longer holds them). The changed lines beside it are worked out by Still with the sentence diff, not taken from the model. Neither version is changed.

The latest review of each session, its excerpt and its comparison stay in `practice.json` until **Clear feedback** or removing the plan. A review saved in v0.2.7's Keep and Try format is dropped when `practice.json` loads; the plan, drafts and progress load as they were. **Pin a takeaway** keeps one line, typed or started from a note's **Pin…**, shown beside every later session's exercise until it is unpinned or replaced. Both work with AI off.

### State and commands

`practice.json` (`src-tauri/src/practice.rs`) holds the one active plan, the current session, completed sessions, each session's draft path, each session's latest review and the pinned takeaway. Draft paths follow renames, moves, folder renames and drags, and the library's move, through the same move code as `ai-off.json`. A draft trashed alone or with its folder is forgotten at once, as is one deleted outside Still when the panel next loads; the plan and its progress stay, and Start makes a new draft (and the folder) again. Either change reaches open panels as `practice-changed`. Removing the plan deletes `practice.json` only; every draft stays. A draft starts as `NN <session title>.md` and, like every library document, is renamed after its first line once the writer types; `practice.json` follows the rename.

| Command | Does |
|---|---|
| `practice_get()` | The active practice, or null. |
| `practice_set_plan(plan)` | Validate and save a plan, or remove it with null. |
| `practice_start(number)` → path | The session's draft, created on first start; makes it current. |
| `practice_complete(number, done)` | Mark a session complete or not. |
| `practice_choose_course()` | An Open panel; reads a file of at most 64 KiB and says whether it is a page with AI off. |
| `practice_export(title, name, text)` | A Save panel for the finished plan or the template. |
| `practice_adapt(course, preferences, source)` → text | The Adapt request above. |
| `practice_feedback(number, text, compare)` → text | One review or comparison request, refused unless AI, feedback and the page's AI are on. |
| `practice_set_review(number, review)` | Keep a checked review, or clear it with null. |
| `practice_pin(pinned)` | Pin one takeaway, or unpin it with null. |

Every change is broadcast as `practice-changed` to every window.

### Left out of v1

Reminders, streaks, unsolicited critique, a marketplace, executable extensions, scores, and any reading of drafts by the model except the text the writer chose and sent.


## 21. Workspaces

### One definition, three ways in

The inspector (`src/workspace/Customize.tsx` and `Controls.tsx`), a portable JSON file and a request to an assistant all produce the same `Workspace`. The file is **one profile**, not a settings patch. See [Novel Writing](docs/workspaces/novel.json) and [Editing](docs/workspaces/editing.json) for complete version 1 examples. The inspector loads these examples directly. An import becomes a new, uniquely named preview, never an instruction to replace a saved workspace.

Every new Customize session opens the right inspector on **Chat**. `WorkspaceChat.tsx` keeps the draft and up to 20 completed exchanges in memory across inspector tabs and full-width preview. Starter prompts fill the input without sending. Each request uses the latest selected profile, including manual edits, not the conversation. Replies summarize differences between validated profiles locally. Saving or canceling unmounts the inspector and discards the transcript. Layout, Style, Bars, Widgets, the example layouts and the external-assistant path do not require AI.

`src/workspace/model.ts` defines the built-in Still profile and the registry for each side panel (id, title, modes, initial side and width limits), appearance tokens and ordered statistics. `toolbar.ts` supplies the formatting command IDs; `FormatBar` maps only those IDs to the editor's existing formatting actions. `widgets.ts` owns the widget language. This is a closed registry: add a new capability in the app, with its validator, view, controls, catalog entry and tests. Data cannot register a component, name a Rust command or choose a CSS property.

Every input goes through `validateWorkspace`, including profiles read from settings. It requires the exact version and fields, checks each allowed value, and reconstructs the result. Colors are six-digit hex values; custom paper and ink must come as a pair with at least 4.5:1 contrast. Missing overrides (`inherit` or `null`) follow Writing settings. Colors apply to the shell, not the inspector. An unreadable collection falls back to Still and blocks overwriting the bad data. Unknown future versions must be migrated explicitly, not merged into the current defaults.

### Preview, persistence and sharing

`useWorkspace` keeps the entire preview in the originating window, with up to 40 undo steps independent of ProseMirror. Slider movements coalesce. Switching, duplicating, renaming, deleting and resetting are ordinary preview edits. Editing Still creates a copy. Cancel returns to the latest saved collection. Save & apply commits all preview edits and the selected profile; the View menu's Restore Default Workspace selects Still, keeping the other profiles. Inside the inspector this reset is itself a preview edit. Temporary View toggles do not rewrite a profile.

The `workspaces` section of `settings.json` is `{revision, active, items}`. `active: null` selects Still; otherwise it must match a saved name exactly. Names are trimmed, 1–48 characters, unique ignoring case; Still is reserved. Up to 32 profiles of 64 KiB each. Rust checks the envelope, bounds, names and expected revision under the settings write protocol. A successful replacement increments the revision in the same critical section as the atomic write. Other windows follow the broadcast but never replace a live preview. Out-of-order snapshots cannot roll back the workspace revision. A stale window can export its work or cancel and reopen; a conflict also refreshes settings in case the broadcast was missed. Generic settings changes cannot overwrite this section.

`src-tauri/src/commands/workspaces.rs` opens the native pickers. Import bounds the read itself, requires UTF-8 `.json` and checks JSON syntax. The renderer checks the full profile before preview. Export writes a single validated, compact profile atomically to the chosen `.json` path. A workspace includes the name, palette, layout, configured goal and widget text; it contains no editor state, document paths, dynamic widget data, research, credentials, AI preferences or session history. Treat text typed into widgets as shareable.

### Stable editors and per-tab views

`layout.ts` gives the window its outer rails (library and Practice), then gives each tab its own page and inner rails (outline, widgets and Research). CSS order changes sides, not the parent or key of an editor. The inspector normally reserves 348 px; below 800 px it overlays. In tight spaces the layout keeps at least 360 px for writing, overlays the library and tools, and folds the outline and widgets into buttons. The page AI switch stays accessible independently of the toolbar and statistics. The default tabs, typography, hover library, formatting bar and fading statistics require no saved data.

Each document keeps its `DocumentSession`, ProseMirror state and optional review model until the tab closes or that feature turns off. Only the active tab renders its review view and installs its shortcuts. No separate review React roots. Research is a direct child of the tab; the margin alone may shift the writing column and uses the measured page gutters. It steps aside for Research and Practice. The per-tab store retains unfinished research questions and proposal instructions across switches. Activity and the review dot belong to the active page. Layout changes do not start a new review or write document content.

### Widgets and assistants

A profile has up to twelve widgets of one to twelve blocks. `WidgetView` binds the active tab's cached whole-document counts, heading positions and section counts to controlled views. Only the binding layer touches the editor. Its navigation action checks the current heading before jumping. Section counts exclude heading text and preamble and refresh on idle, reusing unchanged ProseMirror nodes. Statistics in the status line can describe a selection, but goals and widgets count the entire document. Timers and session deltas are local to their mounted blocks, not saved or shared. Timers use wall-clock deadlines; background tabs need no ticks. Removing or replacing a block can reset it.

`operations.ts` exposes a catalog and a bounded interpreter for `move`, `resize`, `mode`, `show`, `hide`, `items`, `goal`, `setToken` and `widgets`. An enabled on-demand provider receives the catalog, the selected profile and the request. No document, selection, reviewer memory or other workspace is supplied, and the turn has no tools. The same interface works offline by pasting operations from another assistant. At most 40 operations and 64 KiB are accepted. Each operation is checked against allowed IDs and values, applied to a disposable copy, then the whole result is validated and previewed as a single undo step. Bad output changes nothing. A late answer cannot take over a canceled or replaced preview.

The extension boundary is data, not a JavaScript sandbox. Imported and generated widgets use the same seven primitives: `stat`, `goal`, `sections`, `timer`, `session`, `text` and `divider`. React renders supplied strings as text. There is no script, raw HTML, arbitrary CSS, URL, third-party plugin or external-agent execution channel. A future executable widget runtime would need separate isolation and explicit capability grants, not access to this webview.
