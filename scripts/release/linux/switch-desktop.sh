#!/usr/bin/env bash
# Point the desktop's `current` link at an installed release, or back at the one before it:
#   switch-desktop.sh <version> [--force]     current -> <version>, the old target is kept in .previous
#   switch-desktop.sh --rollback [--force]    current -> .previous (running it twice switches back)
#   switch-desktop.sh --status
# Releases live in $IMGGEN2_DESKTOP_ROOT (default ~/heituz-desktop-releases), installed by install-desktop.sh.
# The link is replaced in one rename, so `current` always names a whole release. It refuses while a desktop app
# runs from this root (--force skips that check; the running app keeps its old files either way). The HeiTuz server
# the box runs (imggen2-releases/<sha>, imggen2-switch-release) is a separate install and is not touched.
set -euo pipefail
ROOT="${IMGGEN2_DESKTOP_ROOT:-$HOME/heituz-desktop-releases}"
LINK="$ROOT/current"
say() { echo "[switch-desktop] $*"; }
die() { echo "[switch-desktop] $1" >&2; exit "${2:-1}"; }

target=""; rollback=0; force=0; status=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --rollback) rollback=1; shift ;;
    --force) force=1; shift ;;
    --status) status=1; shift ;;
    -*) die "unknown argument: $1" 2 ;;
    *) [[ -z "$target" ]] || die "one version only" 2; target="$1"; shift ;;
  esac
done

current_name() { if [[ -L "$LINK" ]]; then readlink "$LINK"; fi; }
if [[ $status -eq 1 ]]; then
  echo "current: $(current_name || true)"
  echo "previous: $(cat "$ROOT/.previous" 2>/dev/null || true)"
  exit 0
fi
if [[ $rollback -eq 1 ]]; then
  [[ -z "$target" ]] || die "--rollback takes no version" 2
  [[ -s "$ROOT/.previous" ]] || die "no previous release recorded in $ROOT/.previous" 3
  target="$(cat "$ROOT/.previous")"
fi
[[ -n "$target" ]] || die "usage: switch-desktop.sh <version> | --rollback | --status" 2
[[ "$target" != */* && "$target" != .* && "$target" != current ]] || die "not a release name: $target" 2
# Releases built before the HeiTuz rename ship imggen2-desktop; both names are installed releases, so a rollback can cross that line.
[[ -x "$ROOT/$target/heituz-desktop" || -x "$ROOT/$target/imggen2-desktop" ]] || die "$ROOT/$target is not an installed release (run install-desktop.sh)" 3
[[ ! -e "$LINK" || -L "$LINK" ]] || die "$LINK exists and is not a symlink; refusing" 3

if [[ $force -eq 0 ]]; then
  running="$(ps -eo pid=,args= | grep -F -- "$ROOT/" | grep -E '/(heituz|imggen2)-desktop( |$)' | grep -v -e grep -e "^ *$$ " || true)"
  [[ -z "$running" ]] || die "the desktop app runs from $ROOT; quit it first (or pass --force):"$'\n'"$running" 4
fi

previous="$(current_name || true)"
if [[ "$previous" == "$target" ]]; then say "already current: $target"; exit 0; fi
# .previous is written (in one rename) before the link moves: an interruption in between leaves it naming the
# release that is still current, so a rollback reports "already current" instead of going one release too far back.
if [[ -n "$previous" ]]; then
  printf '%s\n' "$previous" > "$ROOT/.previous.next"
  mv -f "$ROOT/.previous.next" "$ROOT/.previous"
fi
next="$ROOT/.current.next"
rm -f "$next"
ln -s "$target" "$next"
# GNU mv -T and BSD mv -h both rename the link itself instead of moving it into the directory the old link names.
if mv --version >/dev/null 2>&1; then mv -fT "$next" "$LINK"; else mv -fh "$next" "$LINK"; fi
say "current -> $target${previous:+ (previous: $previous)}"
