#!/usr/bin/env bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

tag=${1:?usage: release/tag-release.sh vX.Y.Z}
die() { echo "$*" >&2; exit 1; }

# The five places that carry the version. A release is tagged only when they agree.
versions() {
  echo "src-tauri/tauri.conf.json $(node -p 'require("./src-tauri/tauri.conf.json").version')"
  echo "package.json $(node -p 'require("./package.json").version')"
  echo "package-lock.json $(node -p 'require("./package-lock.json").version')"
  echo "src-tauri/Cargo.toml $(sed -n 's/^version = "\(.*\)"$/\1/p' src-tauri/Cargo.toml | head -1)"
  echo "src-tauri/Cargo.lock $(awk '/^name = "writer"$/ { getline; gsub(/version = |"/, ""); print; exit }' src-tauri/Cargo.lock)"
}
[[ $tag == v* ]] || die "a release tag is v plus the version: v$tag"
wrong=$(versions | awk -v want="${tag#v}" '$2 != want')
[[ -z $wrong ]] || die "$tag needs version ${tag#v} everywhere, but:
$wrong"
[[ -z $(git status --porcelain --untracked-files=no) ]] || die "commit or stash your changes first: the tag names HEAD"
git fetch -q origin main
[[ $(git rev-parse HEAD) == "$(git rev-parse origin/main)" ]] || die "HEAD is not origin/main: release what main holds"
git -c tag.gpgsign=false tag -a "$tag" -m "Still ${tag#v}"
git push origin "$tag"
echo "pushed $tag. Build it with release/build-release.sh $tag on a Mac with Apple silicon and again on x86_64 Linux, then Greg signs and publishes it with release/sign-release.sh $tag"
