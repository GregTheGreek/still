# Writer

A local-first writing app for macOS. You write in plain Markdown files, with formatting shown as you type. AI is optional and off by default: when you connect your own provider, it acts as a researcher, editor and sparring partner, never as the author.

Writer is in early development. [ARCHITECTURE.md](ARCHITECTURE.md) is the plan, including the roadmap.

## Building

Requirements: macOS 13 or later, Xcode command line tools, Node.js 22 or later, and Rust (the version in `src-tauri/rust-toolchain.toml` installs itself through rustup).

```sh
npm ci
npm run tauri dev      # run in development
npm run tauri build    # build Writer.app and a DMG
```

Checks: `npm run typecheck`, `npm test`, and in `src-tauri/`: `cargo fmt --check`, `cargo clippy -- -D warnings`, `cargo test`.

## License

Apache-2.0 (see [LICENSE](LICENSE)). Third-party material and its licenses are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
