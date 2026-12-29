# Still

A quiet writing app for macOS, with an early Linux build. You write in plain Markdown files, with formatting shown as you type, in one column of text and nothing else on screen.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/still-dark.png">
  <img alt="Still showing an essay in a single column of text, with only a word count at the bottom of the window" src="docs/images/still-light.png">
</picture>

## Features

- **Plain files.** Every document is one `.md` file in a folder you own (`~/Still` by default, or one in iCloud Drive). Still saves as you type, and never reformats text you didn't touch.
- **Formatting as you type.** `##`, `**bold**`, lists, quotes, tables and footnotes take effect as you write them, and the markers step out of the way.
- **Nothing on screen but your words.** Tabs, the library and the formatting bar appear when the pointer reaches the window's edges, and the word count fades while you type.
- **Workspaces.** Change the layout, colors, typography, toolbar and statistics, or build a widget from a few blocks. The original Still layout is always available.
- **Writing modes.** Focus mode, typewriter mode, an outline of your headings, find and replace, light and dark themes.
- **Syntax Highlight and Style Check.** Color adjectives, adverbs and repeated words, see a readability score, and get plain-English suggestions for wordy phrases. Both run on your Mac.
- **Optional AI, off by default.** Connect your own Anthropic, OpenAI or OpenAI-compatible provider (Ollama, LM Studio, OpenRouter) to get margin notes, research and proposed edits. AI comments and suggests; it never writes in your document without your say.

Move the pointer to an edge of the window for your tabs, the library or the formatting bar. Start typing and they fade away again.

![The pointer reveals tabs at the top, the library on the left and the formatting bar at the bottom, then the status line fades as the writer types](docs/images/hover-chrome.gif)

Syntax Highlight (⌘⇧H) colors adjectives and adverbs, marks repeated words, and adds a readability score to the status line.

![Syntax Highlight coloring adjectives and adverbs and marking a repeated word, with a readability score in the status line](docs/images/syntax-highlight.png)

## Customize Still

Open **View › Customize Still…** (⌥⌘, on Mac, Ctrl+Alt+, on Linux) or use the button at the bottom of the library. The right panel opens on **Chat**. Describe a change, like “Give me cream paper and a serif font. Move the outline to the right.” With AI enabled, pick a starter to edit or write your own, then press **Enter** to send (**Shift+Enter** for a new line). Keep refining the preview in Chat or switch tabs without losing your draft.

![The Chat tab of Customize Still, with editable starter prompts and a message box beside the draft](docs/images/workspace-preview.png)

- **Layout**, **Style**, **Bars** and **Widgets** work without AI. Move panels, change typography, order formatting tools and statistics, or combine widget blocks. From the built-in **Still** workspace, try **Layout › Novel Writing** for a warm page and a sprint timer, or **Editing** for a section chart and pinned toolbar. Editing Still makes a copy.
- Changes preview in this window only. **Preview** hides the controls; **Edit preview…** brings them back. **Undo** and **Redo** here are separate from document undo. **Cancel** drops the preview. **Save & apply** saves the collection and switches all windows to the selected workspace. **View › Restore Default Workspace** gets the quiet layout back without deleting your saved ones.
- **•••** beside the workspace name holds duplicate, rename, delete, import and export. **Export…** shares one workspace as JSON, including widget text but no documents, account settings or running timers. **Import…** previews a copy instead of overwriting an existing workspace. [Novel Writing](docs/workspaces/novel.json) and [Editing](docs/workspaces/editing.json) are examples.

Each message sends only your current request, the current layout (including widget text) and the available controls to your on-demand model. Documents and the chat transcript are not sent. Chat history ends when you save or cancel. **Use an external assistant** lets you copy the instructions and paste JSON changes back for preview, even with AI off. Neither route runs generated code.

## Install

Download the DMG from [still.gregthegreek.com](https://still.gregthegreek.com) or the [latest release](https://github.com/GregTheGreek/still/releases/latest) and drag Still to Applications. It needs a Mac with Apple silicon and macOS 13 or later.

On Linux (x86_64), releases after 0.2.2 also include a .deb for Debian and Ubuntu (`sudo apt install ./Still_<version>_amd64.deb`) and an AppImage for other distributions. Both need WebKitGTK 4.1. Until that release, build Still from source as below.

## Build from source

You need macOS 13 or later, the Xcode command line tools, Node.js 22 or later, and Rust (the version in `src-tauri/rust-toolchain.toml` installs itself through rustup).

```sh
npm ci
npm run tauri dev      # run in development
npm run tauri build    # build Still.app and a DMG
```

On Linux (x86_64), install WebKitGTK and the D-Bus headers first, then build a .deb and an AppImage the same way. On Debian or Ubuntu:

```sh
sudo apt install build-essential libwebkit2gtk-4.1-dev libdbus-1-dev
npm ci
npm run tauri build    # build a .deb and an AppImage
```

On Linux, Syntax Highlight marks repeated words but not parts of speech, and closing the last window quits Still. [ARCHITECTURE.md](ARCHITECTURE.md) section 6 lists every difference.

Checks: `npm run typecheck` and `npm test`, then in `src-tauri/`: `cargo fmt --check`, `cargo clippy -- -D warnings` and `cargo test`.

[ARCHITECTURE.md](ARCHITECTURE.md) explains how Still is built: the editor, the library, the macOS and Linux shell, the AI subsystem and the release process.

## License

Still is licensed under [Apache-2.0](LICENSE). Parts of the editor, Style Check and AI code are adapted from [Textus](https://github.com/CatVinci-Studio/Textus) and keep Textus's MIT license notice. The IBM Plex fonts are under the SIL Open Font License. [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) lists the adapted files and every license in full.
