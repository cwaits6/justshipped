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
