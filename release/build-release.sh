#!/usr/bin/env bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

tag=${1:?usage: release/build-release.sh vX.Y.Z}
version=${tag#v}
slug=${STILL_RELEASE_REPO:-GregTheGreek/still}
die() { echo "$*; not building" >&2; exit 1; }

# One script for both builds: a Mac with Apple silicon builds the DMG and the
# Mac update archive, an x86_64 Linux machine the AppImage and the .deb. Each
# adds its files to the same draft, in either order.
case $(uname -sm) in
  "Darwin arm64") platform=mac ;;
  "Linux x86_64") platform=linux ;;
  *) die "a release is built on a Mac with Apple silicon or on x86_64 Linux" ;;
esac

for c in gh node npm cargo; do command -v "$c" >/dev/null || die "this needs $c"; done
gh auth status >/dev/null 2>&1 || die "gh is not signed in (gh auth login, or set GH_TOKEN)"
if [[ $platform == linux ]]; then
  command -v pkg-config >/dev/null && pkg-config --exists webkit2gtk-4.1 dbus-1 ||
    die "this needs WebKitGTK and libdbus (sudo apt-get install pkg-config libwebkit2gtk-4.1-dev libdbus-1-dev)"
  # The release profile links the whole app as one LTO unit; on a 4 GB
  # machine the kernel kills that link after about 20 minutes.
  memory=$(awk '/^(MemTotal|SwapTotal):/ { kb += $2 } END { print int(kb / 1048576) }' /proc/meminfo)
  ((memory >= 8)) || echo "warning: this machine has ${memory} GB of memory and swap; the release build's final link may run out below 8 GB" >&2
fi
commit=$(git rev-parse --verify -q "$tag^{commit}") || die "there is no tag $tag here: run release/tag-release.sh $tag first"
[[ $(git rev-parse HEAD) == "$commit" ]] || die "HEAD is not $tag: check it out first (git switch --detach $tag)"
[[ -z $(git status --porcelain) ]] || die "the working tree has changes, so the build would not be $tag"
[[ $(node -p 'require("./src-tauri/tauri.conf.json").version') == "$version" ]] || die "tauri.conf.json at $tag is not version $version"
draft=$(gh release view "$tag" -R "$slug" --json isDraft -q .isDraft 2>/dev/null || echo none)
[[ $draft != false ]] || die "$slug has already published $tag"

bundle=src-tauri/target/release/bundle
stage=src-tauri/target/release-stage
rm -rf "$bundle" "$stage"
mkdir -p "$stage"
npm ci

if [[ $platform == mac ]]; then
  name=Still_${version}_aarch64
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
  files=("$stage/$name.dmg" "$stage/$name.app.tar.gz")
else
  name=Still_${version}_amd64
  # The updater installs the AppImage and the .deb themselves, so Linux needs
  # no update archives and no throwaway key. The Tauri CLI asks rustc for the
  # host from the repository root, outside rust-toolchain.toml.
  RUSTUP_TOOLCHAIN=$(sed -n 's/^channel = "\(.*\)"$/\1/p' src-tauri/rust-toolchain.toml)
  export RUSTUP_TOOLCHAIN
  npm run tauri build -- --bundles deb,appimage
  cp "$bundle/appimage/$name.AppImage" "$bundle/deb/$name.deb" "$stage/"
  files=("$stage/$name.AppImage" "$stage/$name.deb")
fi

notes="**Mac** (Apple silicon, macOS 13 or later): download the DMG, open it and drag Still to Applications.

**Linux** (x86_64): on Debian or Ubuntu, download the .deb and install it with sudo apt install ./Still_${version}_amd64.deb; updates from Settings › About ask for your password. Elsewhere, download the AppImage, make it executable and open it; its updates need no password. Both need WebKitGTK 4.1."

# A draft serves nobody: installed copies see the release only after
# release/sign-release.sh signs the Mac app with Developer ID, has Apple notarize
# it, adds the updater signatures and latest.json and publishes it.
# The other build may have created the draft while this one ran.
draft=$(gh release view "$tag" -R "$slug" --json isDraft -q .isDraft 2>/dev/null || echo none)
[[ $draft != false ]] || die "$slug published $tag while this built"
if [[ $draft == none ]]; then
  gh release create "$tag" -R "$slug" --verify-tag --draft --title "Still $version" --notes "$notes" "${files[@]}"
else
  gh release upload "$tag" -R "$slug" --clobber "${files[@]}"
fi
echo "added the $platform files to the draft of $tag. Once it has the Mac and Linux files, Greg signs and publishes it on his Mac with: release/sign-release.sh $tag"
