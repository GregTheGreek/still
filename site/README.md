# still.gregthegreek.com

The download page for Still: one Cloudflare Worker ([worker.js](worker.js)) on the `still.gregthegreek.com` custom domain.

It reads GitHub's releases API on each request, so a new published release appears within five minutes with no change here. Downloads link to the release files on GitHub, and `/download/mac`, `/download/appimage` and `/download/deb` redirect to the newest build of each kind. Screenshots, fonts and the Practice template and AI prompt (`docs/practice/`, served at `/practice/template.md` and `/practice/prompt.md`) come from this repository's `main` branch. The hero is a working miniature of the editor, the `demo` function in `worker.js`, inlined as the page's only script: its keys toggle focus mode, typewriter mode, Syntax Highlight and the theme with the app's shortcuts, and it respects reduced motion. The last good release list is kept in Workers KV and served when GitHub's anonymous rate limit refuses a request.

The page sends a content security policy (`securityHeaders` in `worker.js`) that allows its one script by hash, its own style block, and images, fonts and requests to this site only. A second script, or an image or font from another site, needs a change to that policy. Run `node site/check.mjs` before a deploy: it fails when the page and the policy disagree.

To deploy a change, run `npx wrangler deploy` in this folder with a Cloudflare login for Greg's account.
