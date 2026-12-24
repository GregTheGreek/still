#!/usr/bin/env bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

tag=${1:?usage: release/sign-release.sh vX.Y.Z}
version=${tag#v}
slug=${STILL_RELEASE_REPO:-GregTheGreek/still}
key=${STILL_UPDATER_KEY:-op://writer/writer updater signing key}
die() { echo "$*; not releasing" >&2; exit 1; }

for c in gh op node npm cargo; do command -v "$c" >/dev/null || die "this needs $c"; done
[[ $(uname -sm) == "Darwin arm64" ]] || die "a release is built on a Mac with Apple silicon"
commit=$(git rev-parse --verify -q "$tag^{commit}") || die "there is no tag $tag here: run release/tag-release.sh $tag first"
[[ $(git rev-parse HEAD) == "$commit" ]] || die "HEAD is not $tag: check it out first (git switch --detach $tag)"
[[ -z $(git status --porcelain) ]] || die "the working tree has changes, so the build would not be $tag"
[[ $(node -p 'require("./src-tauri/tauri.conf.json").version') == "$version" ]] || die "tauri.conf.json at $tag is not version $version"
! gh release view "$tag" -R "$slug" >/dev/null 2>&1 || die "$slug already has a release for $tag"

bundle=src-tauri/target/release/bundle
stage=src-tauri/target/release-stage
name=Still_${version}_aarch64
rm -rf "$bundle" "$stage"
npm ci

# The updater key leaves 1Password only for this build; it is never written to disk.
echo "1Password asks to unlock the updater key"
private=$(op read "$key/Private Key")
password=$(op read "$key/password")
TAURI_SIGNING_PRIVATE_KEY=$private TAURI_SIGNING_PRIVATE_KEY_PASSWORD=$password \
  npm run tauri build -- --config '{"bundle":{"createUpdaterArtifacts":true}}'
unset private password

mkdir -p "$stage"
cp "$bundle/dmg/$name.dmg" "$stage/"
cp "$bundle/macos/Still.app.tar.gz" "$stage/$name.app.tar.gz"
cp "$bundle/macos/Still.app.tar.gz.sig" "$stage/$name.app.tar.gz.sig"

# Installed copies accept an update only from the key in tauri.conf.json, so a
# signature from any other key must never be published.
node -e '
  const fs = require("fs");
  const keyId = (b64) => Buffer.from(Buffer.from(b64, "base64").toString().trim().split("\n")[1], "base64").subarray(2, 10).toString("hex");
  const pinned = keyId(require("./src-tauri/tauri.conf.json").plugins.updater.pubkey);
  const signed = keyId(fs.readFileSync(process.argv[1], "utf8"));
  if (pinned !== signed) { console.error(`the archive is signed with key ${signed}, but the app trusts ${pinned}`); process.exit(1); }
' "$stage/$name.app.tar.gz.sig" || die "the updater key in 1Password is not the one in tauri.conf.json"

notes="For Macs with Apple silicon, macOS 13 or later. Download the DMG and drag Still to Applications.

This build isn't signed by Apple, so the first time you open it macOS refuses. Open System Settings › Privacy & Security, scroll down and choose **Open Anyway** next to Still. Updates installed from Settings › About don't ask again."
node -e '
  const fs = require("fs");
  const [version, notes, sig, url, out] = process.argv.slice(1);
  const archive = { signature: fs.readFileSync(sig, "utf8"), url };
  const feed = { version, notes, pub_date: new Date().toISOString(), platforms: { "darwin-aarch64": archive, "darwin-aarch64-app": archive } };
  fs.writeFileSync(out, JSON.stringify(feed, null, 2) + "\n");
' "$version" "$notes" "$stage/$name.app.tar.gz.sig" "https://github.com/$slug/releases/download/$tag/$name.app.tar.gz" "$stage/latest.json"

# A draft serves nobody, so installed copies see the release only when every file is up.
gh release create "$tag" -R "$slug" --verify-tag --draft --title "Still $version" --notes "$notes" \
  "$stage/$name.dmg" "$stage/$name.app.tar.gz" "$stage/$name.app.tar.gz.sig" "$stage/latest.json"
gh release edit "$tag" -R "$slug" --draft=false --latest >/dev/null
echo "published $tag: https://github.com/$slug/releases/tag/$tag"
