# still.gregthegreek.com

The download page for Still: one Cloudflare Worker ([worker.js](worker.js)) on the `still.gregthegreek.com` custom domain.

It reads GitHub's releases API on each request, so a new published release appears within five minutes with no change here. Downloads link to the release files on GitHub, and `/download/mac`, `/download/appimage` and `/download/deb` redirect to the newest build of each kind. Screenshots and fonts come from this repository's `main` branch. The last good release list is kept in Workers KV and served when GitHub's anonymous rate limit refuses a request.

To deploy a change, run `npx wrangler deploy` in this folder with a Cloudflare login for Greg's account.
