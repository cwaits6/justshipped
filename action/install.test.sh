#!/bin/sh
# SPDX-License-Identifier: Apache-2.0
#
# Tests install.sh against a fake release folder. No network.
set -eu

here="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

release="$work/release"
mkdir -p "$release"
printf '#!/bin/sh\necho 0.0.0-pebble\n' >"$release/justshipped-linux-x64"

sums() {
  if command -v sha256sum >/dev/null 2>&1; then
    (cd "$release" && sha256sum "$@")
  else
    (cd "$release" && shasum -a 256 "$@")
  fi
}

# Runs install.sh for linux-x64 against the fake release; output goes to $work/out.
run_install() {
  JUSTSHIPPED_RELEASE_DIR="$release" JUSTSHIPPED_INSTALL_DIR="$1" \
    JUSTSHIPPED_OS="${2:-Linux}" JUSTSHIPPED_ARCH="${3:-X64}" \
    sh "$here/install.sh" "${4:-install}" >"$work/out" 2>&1
}

ok() { printf 'ok - %s\n' "$1"; }
die() {
  printf 'not ok - %s\n' "$1" >&2
  cat "$work/out" >&2 || true
  exit 1
}

case="a matching checksum installs a runnable executable"
sums justshipped-linux-x64 >"$release/SHA256SUMS"
run_install "$work/good" || die "$case"
[ -x "$work/good/justshipped" ] || die "$case"
[ "$("$work/good/justshipped")" = "0.0.0-pebble" ] || die "$case"
ok "$case"

case="resolve prints the tag and the asset name"
run_install "$work/unused" Windows X64 resolve || die "$case"
grep -qx 'tag=local' "$work/out" || die "$case"
grep -qx 'asset=justshipped-windows-x64.exe' "$work/out" || die "$case"
ok "$case"

case="a tampered executable is refused"
printf 'x' >>"$release/justshipped-linux-x64"
if run_install "$work/tampered"; then die "$case"; fi
grep -q 'checksum mismatch' "$work/out" || die "$case"
[ ! -e "$work/tampered" ] || die "$case"
ok "$case"

case="an executable missing from SHA256SUMS is refused"
: >"$release/SHA256SUMS"
if run_install "$work/missing"; then die "$case"; fi
grep -q 'checksum' "$work/out" || die "$case"
[ ! -e "$work/missing" ] || die "$case"
ok "$case"

case="an unsupported platform is refused"
if run_install "$work/unsupported" Windows ARM64; then die "$case"; fi
grep -q 'unsupported platform' "$work/out" || die "$case"
[ ! -e "$work/unsupported" ] || die "$case"
ok "$case"

# Version checks run before any URL is built, so these never reach the network.
case="a malformed version is refused before any download"
# shellcheck disable=SC2016 # literal, never expanded
for bad in 'v1.2.3/../x' 'v1.2.3;id' 'main' '$(id)' 'v1' 'local'; do
  if JUSTSHIPPED_VERSION="$bad" JUSTSHIPPED_OS=Linux JUSTSHIPPED_ARCH=X64 \
    sh "$here/install.sh" resolve >"$work/out" 2>&1; then
    die "$case ($bad)"
  fi
  grep -q 'invalid version' "$work/out" || die "$case ($bad)"
done
ok "$case"

case="a v prefix is dropped: releases are tagged without one"
JUSTSHIPPED_VERSION=v1.2.3-rc.1 JUSTSHIPPED_OS=Linux JUSTSHIPPED_ARCH=ARM64 \
  sh "$here/install.sh" resolve >"$work/out" 2>&1 || die "$case"
grep -qx 'tag=1.2.3-rc.1' "$work/out" || die "$case"

case="with no version, the action's own package.json version is used"
printf '{\n  "name": "justshipped",\n  "version": "0.4.2",\n  "dependencies": { "x": { "version": "9.9.9" } }\n}\n' >"$work/package.json"
JUSTSHIPPED_DEFAULT_VERSION_FILE="$work/package.json" JUSTSHIPPED_OS=Linux JUSTSHIPPED_ARCH=X64 \
  sh "$here/install.sh" resolve >"$work/out" 2>&1 || die "$case"
grep -qx 'tag=0.4.2' "$work/out" || die "$case"

case="an explicit version wins over the action's own"
JUSTSHIPPED_VERSION=1.0.0 JUSTSHIPPED_DEFAULT_VERSION_FILE="$work/package.json" JUSTSHIPPED_OS=Linux JUSTSHIPPED_ARCH=X64 \
  sh "$here/install.sh" resolve >"$work/out" 2>&1 || die "$case"
grep -qx 'tag=1.0.0' "$work/out" || die "$case"

case="a plain version is used as it is"
JUSTSHIPPED_VERSION=1.2.3 JUSTSHIPPED_OS=Linux JUSTSHIPPED_ARCH=ARM64 \
  sh "$here/install.sh" resolve >"$work/out" 2>&1 || die "$case"
grep -qx 'tag=1.2.3' "$work/out" || die "$case"
grep -qx 'asset=justshipped-linux-arm64' "$work/out" || die "$case"
ok "$case"
