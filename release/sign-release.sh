#!/usr/bin/env bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

tag=${1:?usage: release/sign-release.sh vX.Y.Z}
version=${tag#v}
slug=${STILL_RELEASE_REPO:-GregTheGreek/still}
item=${STILL_UPDATER_ITEM:-Writer updater signing key}
name=Still_${version}_aarch64
die() { echo "$*; not signing" >&2; exit 1; }

for c in gh op node npx plutil; do command -v "$c" >/dev/null || die "this needs $c"; done
gh auth status >/dev/null 2>&1 || die "gh is not signed in (gh auth login)"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

git fetch -q origin main "refs/tags/$tag:refs/tags/$tag" 2>/dev/null || die "could not fetch tag $tag from origin"
commit=$(git rev-parse "$tag^{commit}")
git merge-base --is-ancestor "$commit" origin/main || die "$tag is not on main"
git show "$commit:src-tauri/tauri.conf.json" >"$tmp/tauri.conf.json"
git show "$commit:package.json" >"$tmp/package.json"
[[ $(node -p 'require(process.argv[1]).version' "$tmp/tauri.conf.json") == "$version" ]] || die "tauri.conf.json at $tag is not version $version"

[[ $(gh release view "$tag" -R "$slug" --json isDraft -q .isDraft) == true ]] ||
  die "$slug has no draft for $tag: release/build-release.sh $tag stages one"
gh release download "$tag" -R "$slug" -D "$tmp" -p "$name.app.tar.gz"
archive=$tmp/$name.app.tar.gz
tar -xzOf "$archive" Still.app/Contents/Info.plist >"$tmp/Info.plist" || die "the draft's archive holds no Still.app"
built=$(plutil -extract CFBundleShortVersionString raw "$tmp/Info.plist")
[[ $built == "$version" ]] || die "the draft's archive is Still $built, not $version"
echo "the draft of $tag holds Still $version, built from commit ${commit:0:12} on main"

# The updater key leaves 1Password only for this signature; it is never written to disk.
# The item is found by its title in any vault: the key is in a field named
# "private key" or in its notes, the key's password in its password field.
echo "1Password asks to unlock the updater key \"$item\""
entry=$(op item get "$item" --reveal --format json </dev/null) || die "1Password has no item \"$item\" that op can read (set STILL_UPDATER_ITEM to its title)"
pick() { printf %s "$entry" | node -e '
  const fields = JSON.parse(require("fs").readFileSync(0, "utf8")).fields || [];
  const isKey = (f) => (f.label || "").toLowerCase() === "private key" || f.id === "notesPlain";
  const looksLikeKey = (v) => Buffer.from(v.trim(), "base64").toString().startsWith("untrusted comment:");
  const f = process.argv[1] === "key"
    ? fields.find((f) => isKey(f) && f.value && looksLikeKey(f.value))
    : fields.find((f) => f.id === "password" || f.purpose === "PASSWORD");
  if (!f || !f.value) process.exit(1);
  process.stdout.write(f.value.trim());
'  "$1"; }
private=$(pick key) || die "\"$item\" has no Tauri private key in a field named \"private key\" or in its notes"
password=$(pick password) || die "\"$item\" has no password"
echo "1Password gave the key; signing the archive"
TAURI_SIGNING_PRIVATE_KEY=$private TAURI_SIGNING_PRIVATE_KEY_PASSWORD=$password \
  npx --yes "@tauri-apps/cli@$(node -p 'require(process.argv[1]).devDependencies["@tauri-apps/cli"]' "$tmp/package.json")" signer sign "$archive" </dev/null >/dev/null
unset entry private password

# Installed copies accept an update only from the key in tauri.conf.json, so a
# signature from any other key must never be published.
keyId() { node -e 'console.log(Buffer.from(Buffer.from(process.argv[1], "base64").toString().trim().split("\n")[1], "base64").subarray(2, 10).toString("hex"))' "$1"; }
pinned=$(keyId "$(node -p 'require(process.argv[1]).plugins.updater.pubkey' "$tmp/tauri.conf.json")")
signed=$(keyId "$(cat "$archive.sig")")
[[ $pinned == "$signed" ]] || die "the key in 1Password ($signed) is not the one the app trusts ($pinned)"

gh release view "$tag" -R "$slug" --json body -q .body >"$tmp/notes"
node -e '
  const fs = require("fs");
  const [version, notes, sig, url, out] = process.argv.slice(1);
  const archive = { signature: fs.readFileSync(sig, "utf8"), url };
  const feed = { version, notes: fs.readFileSync(notes, "utf8").trim().replace(/\*\*(.+?)\*\*/g, (_, s) => s), pub_date: new Date().toISOString(), platforms: { "darwin-aarch64": archive, "darwin-aarch64-app": archive } };
  fs.writeFileSync(out, JSON.stringify(feed, null, 2) + "\n");
' "$version" "$tmp/notes" "$archive.sig" "https://github.com/$slug/releases/download/$tag/$name.app.tar.gz" "$tmp/latest.json"

echo "signed with the key the app trusts; uploading the signature and latest.json"
gh release upload "$tag" -R "$slug" --clobber "$archive.sig" "$tmp/latest.json"
gh release edit "$tag" -R "$slug" --draft=false --latest >/dev/null
echo "signed and published $tag: https://github.com/$slug/releases/tag/$tag"
