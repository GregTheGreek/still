#!/usr/bin/env bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

usage="usage: release/sign-release.sh vX.Y.Z [--mac-only]"
tag=${1:?$usage}
mac_only=false
case ${2:-} in
  "") ;;
  --mac-only) mac_only=true ;;
  *) echo "$usage" >&2; exit 1 ;;
esac
version=${tag#v}
slug=${STILL_RELEASE_REPO:-GregTheGreek/still}
item=${STILL_UPDATER_ITEM:-Writer updater signing key}
name=Still_${version}_aarch64
linux=Still_${version}_amd64
die() { echo "$*; not signing" >&2; exit 1; }

for c in gh op node npx plutil tar; do command -v "$c" >/dev/null || die "this needs $c"; done
gh auth status >/dev/null 2>&1 || die "gh is not signed in (gh auth login)"
# The Developer ID certificate and the notarization password, before anything else.
release/notarize-mac.sh --check || die "the Mac app can't be signed with Developer ID here"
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
# The files installed copies update from: the Mac archive, and the AppImage
# and the .deb, which the updater installs as they are.
signed=("$name.app.tar.gz")
$mac_only || signed+=("$linux.AppImage" "$linux.deb")
assets=$(gh release view "$tag" -R "$slug" --json assets -q '.assets[].name')
for f in "${signed[@]}"; do
  grep -qxF "$f" <<<"$assets" || die "the draft of $tag has no $f: release/build-release.sh $tag adds it, on $([[ $f == *.app.tar.gz ]] && echo "a Mac" || echo "x86_64 Linux") (or pass --mac-only to publish without Linux)"
  gh release download "$tag" -R "$slug" -D "$tmp" -p "$f"
done

archive=$tmp/$name.app.tar.gz
tar -xzOf "$archive" Still.app/Contents/Info.plist >"$tmp/Info.plist" || die "the draft's archive holds no Still.app"
built=$(plutil -extract CFBundleShortVersionString raw "$tmp/Info.plist")
[[ $built == "$version" ]] || die "the draft's archive is Still $built, not $version"
if ! $mac_only; then
  # A .deb is an ar archive; its control.tar.gz member holds the control file.
  control=$(node -e '
    const b = require("fs").readFileSync(process.argv[1]);
    for (let o = 8; o + 60 <= b.length; ) {
      const name = b.toString("latin1", o, o + 16).trim().replace(/\/$/, "");
      const size = parseInt(b.toString("latin1", o + 48, o + 58), 10);
      if (name === "control.tar.gz") { process.stdout.write(b.subarray(o + 60, o + 60 + size)); process.exit(0); }
      o += 60 + size + (size % 2);
    }
    process.exit(1);
  ' "$tmp/$linux.deb" | tar -xzOf - control) || die "the draft's .deb holds no package control file"
  built=$(sed -n 's/^Version: //p' <<<"$control")
  [[ $built == "$version" ]] || die "the draft's .deb is Still $built, not $version"
  grep -qx "Architecture: amd64" <<<"$control" || die "the draft's .deb is not for amd64"
  # An AppImage is an ELF executable with "AI" and type 2 at byte 8.
  node -e '
    const b = require("fs").readFileSync(process.argv[1]).subarray(0, 11);
    process.exit(b.subarray(0, 4).toString("latin1") === "\x7fELF" && b.subarray(8, 11).toString("latin1") === "AI\x02" ? 0 : 1);
  ' "$tmp/$linux.AppImage" || die "the draft's $linux.AppImage is not an AppImage"
fi
echo "the draft of $tag holds Still $version (${signed[*]}), built from commit ${commit:0:12} on main"

# Apple's signature goes inside the archive, so it comes before the updater's.
grep -qxF "$name.dmg" <<<"$assets" || die "the draft of $tag has no $name.dmg: release/build-release.sh $tag adds it, on a Mac"
gh release download "$tag" -R "$slug" -D "$tmp" -p "$name.dmg"
release/notarize-mac.sh "$archive" "$tmp/$name.dmg"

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
echo "1Password gave the key; signing the update files"
cli="@tauri-apps/cli@$(node -p 'require(process.argv[1]).devDependencies["@tauri-apps/cli"]' "$tmp/package.json")"
for f in "${signed[@]}"; do
  TAURI_SIGNING_PRIVATE_KEY=$private TAURI_SIGNING_PRIVATE_KEY_PASSWORD=$password \
    npx --yes "$cli" signer sign "$tmp/$f" </dev/null >/dev/null
done
unset entry private password

# Installed copies accept an update only from the key in tauri.conf.json, so a
# signature from any other key must never be published.
keyId() { node -e 'console.log(Buffer.from(Buffer.from(process.argv[1], "base64").toString().trim().split("\n")[1], "base64").subarray(2, 10).toString("hex"))' "$1"; }
pinned=$(keyId "$(node -p 'require(process.argv[1]).plugins.updater.pubkey' "$tmp/tauri.conf.json")")
for f in "${signed[@]}"; do
  key=$(keyId "$(cat "$tmp/$f.sig")")
  [[ $pinned == "$key" ]] || die "the key in 1Password ($key) is not the one the app trusts ($pinned)"
done

gh release view "$tag" -R "$slug" --json body -q .body >"$tmp/notes"
# The updater looks for "{os}-{arch}-{installer}" first, then "{os}-{arch}".
# Linux has no plain entry: a .deb install falling back to one would download
# an AppImage it can't install.
node -e '
  const fs = require("fs");
  const [version, notes, dir, base, out, ...files] = process.argv.slice(1);
  const entry = (f) => ({ signature: fs.readFileSync(`${dir}/${f}.sig`, "utf8"), url: `${base}/${f}` });
  const platforms = {};
  for (const f of files) {
    if (f.endsWith(".app.tar.gz")) platforms["darwin-aarch64"] = platforms["darwin-aarch64-app"] = entry(f);
    else if (f.endsWith(".AppImage")) platforms["linux-x86_64-appimage"] = entry(f);
    else if (f.endsWith(".deb")) platforms["linux-x86_64-deb"] = entry(f);
  }
  const feed = { version, notes: fs.readFileSync(notes, "utf8").trim().replace(/\*\*(.+?)\*\*/g, (_, s) => s), pub_date: new Date().toISOString(), platforms };
  fs.writeFileSync(out, JSON.stringify(feed, null, 2) + "\n");
' "$version" "$tmp/notes" "$tmp" "https://github.com/$slug/releases/download/$tag" "$tmp/latest.json" "${signed[@]}"

echo "signed with the key the app trusts; uploading the notarized Mac files, the signatures and latest.json"
sigs=()
for f in "${signed[@]}"; do sigs+=("$tmp/$f.sig"); done
gh release upload "$tag" -R "$slug" --clobber "$archive" "$tmp/$name.dmg" "${sigs[@]}" "$tmp/latest.json"
gh release edit "$tag" -R "$slug" --draft=false --latest >/dev/null
echo "signed and published $tag: https://github.com/$slug/releases/tag/$tag"
