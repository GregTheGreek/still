#!/usr/bin/env bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

tag=${1:?usage: release/build-release.sh vX.Y.Z}
version=${tag#v}
slug=${STILL_RELEASE_REPO:-GregTheGreek/still}
die() { echo "$*; not building" >&2; exit 1; }

for c in gh node npm cargo; do command -v "$c" >/dev/null || die "this needs $c"; done
gh auth status >/dev/null 2>&1 || die "gh is not signed in (gh auth login, or set GH_TOKEN)"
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
mkdir -p "$stage"
npm ci

# Tauri makes the update archive only with a signing key. This build uses a
# throwaway key and drops its signature: release/sign-release.sh signs the
# archive with the updater key on Greg's computer.
throwaway=$(mktemp -d)
trap 'rm -rf "$throwaway"' EXIT
password=$(openssl rand -hex 16)
npx tauri signer generate --ci -p "$password" -w "$throwaway/key" >/dev/null
TAURI_SIGNING_PRIVATE_KEY=$(cat "$throwaway/key") TAURI_SIGNING_PRIVATE_KEY_PASSWORD=$password \
  npm run tauri build -- --config '{"bundle":{"createUpdaterArtifacts":true}}'

cp "$bundle/dmg/$name.dmg" "$stage/"
cp "$bundle/macos/Still.app.tar.gz" "$stage/$name.app.tar.gz"

notes="For Macs with Apple silicon, macOS 13 or later. Download the DMG and drag Still to Applications.

This build isn't signed by Apple, so the first time you open it macOS refuses. Open System Settings › Privacy & Security, scroll down and choose **Open Anyway** next to Still. Updates installed from Settings › About don't ask again."

# A draft serves nobody: installed copies see the release only after
# release/sign-release.sh adds the signature and latest.json and publishes it.
gh release create "$tag" -R "$slug" --verify-tag --draft --title "Still $version" --notes "$notes" \
  "$stage/$name.dmg" "$stage/$name.app.tar.gz"
echo "staged a draft of $tag. Greg signs and publishes it on his Mac with: release/sign-release.sh $tag"
