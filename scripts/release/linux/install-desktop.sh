#!/usr/bin/env bash
# Unpack a Linux desktop package into its own release folder (it does not switch to it):
#   install-desktop.sh <HeiTuz-<version>-linux-<arch>.tar.gz> [--sha256 <hex>]
# The archive must match its SHA-256: --sha256, or the <archive>.sha256 file build-desktop.mjs writes beside it.
# It lands in $IMGGEN2_DESKTOP_ROOT/<version> (default ~/heituz-desktop-releases/<version>); switch-desktop.sh
# then points `current` at it. A version already installed from the same archive is left alone; one installed from
# a different archive is refused. Nothing outside that root is written, and no running app is touched.
set -euo pipefail
ROOT="${IMGGEN2_DESKTOP_ROOT:-$HOME/heituz-desktop-releases}"
say() { echo "[install-desktop] $*"; }
die() { echo "[install-desktop] $1" >&2; exit "${2:-1}"; }

archive=""; expected=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --sha256) [[ $# -ge 2 ]] || die "--sha256 needs a value" 2; expected="$2"; shift 2 ;;
    -*) die "unknown argument: $1" 2 ;;
    *) [[ -z "$archive" ]] || die "one archive only" 2; archive="$1"; shift ;;
  esac
done
[[ -n "$archive" ]] || die "usage: install-desktop.sh <HeiTuz-<version>-linux-<arch>.tar.gz> [--sha256 <hex>]" 2
[[ -f "$archive" ]] || die "no such archive: $archive" 2

name="$(basename "$archive")"
# Archives built before the HeiTuz rename are named ImgGen2-<version>-...; they stay installable as a rollback target.
if [[ ! "$name" =~ ^(HeiTuz|ImgGen2)-([0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?)-linux-(x64|arm64)\.tar\.gz$ ]]; then
  die "not a desktop package name (HeiTuz-<version>-linux-<x64|arm64>.tar.gz, or a pre-rename ImgGen2-...): $name" 2
fi
version="${BASH_REMATCH[2]}"; arch="${BASH_REMATCH[4]}"

host_arch="${IMGGEN2_DESKTOP_HOST_ARCH:-$(uname -m)}"
case "$host_arch" in x86_64|amd64) host_arch=x64 ;; aarch64) host_arch=arm64 ;; esac
[[ "$arch" == "$host_arch" ]] || die "package is for $arch, this machine is $host_arch" 2

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum -- "$1" | cut -d' ' -f1; else shasum -a 256 -- "$1" | cut -d' ' -f1; fi
}
if [[ -z "$expected" ]]; then
  [[ -f "$archive.sha256" ]] || die "no checksum: pass --sha256 or put $name.sha256 beside the archive" 2
  read -r expected _ < "$archive.sha256" || true
fi
expected="$(printf '%s' "$expected" | tr 'A-F' 'a-f')"
[[ "$expected" =~ ^[0-9a-f]{64}$ ]] || die "checksum is not a SHA-256 hex digest: $expected" 2
actual="$(sha256_of "$archive")"
[[ "$actual" == "$expected" ]] || die "SHA-256 mismatch for $name: expected $expected, got $actual" 5
say "sha256 ok $actual"

dest="$ROOT/$version"
stamp=".heituz-archive.sha256"
if [[ -e "$dest" ]]; then
  if [[ -f "$dest/$stamp" && "$(cat "$dest/$stamp")" == "$actual" ]]; then say "already installed: $dest"; exit 0; fi
  die "$dest exists and was not installed from this archive; remove it first" 3
fi

mkdir -p "$ROOT"
incoming="$(mktemp -d "$ROOT/.incoming-$version-XXXXXX")"
trap 'rm -rf "$incoming"' EXIT
tar -xzf "$archive" -C "$incoming"
# electron-builder puts the app in one top folder (HeiTuz-<version>-linux-<arch>); a flat archive is accepted too.
src="$incoming"
shopt -s nullglob dotglob
entries=("$incoming"/*)
shopt -u nullglob dotglob
if [[ ${#entries[@]} -eq 1 && -d "${entries[0]}" && ! -L "${entries[0]}" ]]; then src="${entries[0]}"; fi
# Archives built before the HeiTuz rename ship imggen2-desktop; installing one is how a rollback target gets back on the box.
[[ ( -f "$src/heituz-desktop" && -x "$src/heituz-desktop" ) || ( -f "$src/imggen2-desktop" && -x "$src/imggen2-desktop" ) ]] || die "archive has no executable heituz-desktop (or pre-rename imggen2-desktop) at its top" 4
[[ -f "$src/resources/app/package.json" ]] || die "archive has no resources/app/package.json" 4
printf '%s' "$actual" > "$src/$stamp"
# Same file system as $ROOT, so the finished folder appears in one rename. GNU mv -T fails when another install
# created $dest meanwhile instead of moving the folder into it (BSD mv has no -T; the box runs GNU coreutils).
if mv --version >/dev/null 2>&1; then mv -T "$src" "$dest"; else mv "$src" "$dest"; fi
say "installed $version to $dest"
say "next: $(dirname "$0")/switch-desktop.sh $version"
