#!/usr/bin/env bash
# Start the desktop app from $IMGGEN2_DESKTOP_ROOT/current (default ~/heituz-desktop-releases/current):
#   run-desktop.sh [--no-seed-settings] [--no-sandbox] [--allow-own-server] [app arguments...]
# - Needs a display: DISPLAY (X11) or WAYLAND_DISPLAY. Without one it stops with an error instead of letting
#   Electron fail later.
# - The Chromium sandbox stays on. It needs unprivileged user namespaces or a root-owned setuid chrome-sandbox; when
#   neither is there it stops and says how to fix it. Turning the sandbox off is opt-in only: --no-sandbox or
#   ELECTRON_DISABLE_SANDBOX=1. Electron turns the sandbox off when ELECTRON_DISABLE_SANDBOX is set at all, so any
#   other value (0, empty, true) is removed from the environment with a warning instead of reaching the app.
# - Settings: the app must attach to the HeiTuz server the box already runs, never offer to take it over. On first
#   use the wrapper copies desktop-settings.box.json (beside this script, symlinks resolved) to the app's settings
#   file ${XDG_CONFIG_HOME:-~/.config}/HeiTuz/desktop-settings.json (the userData folder of the current release; a release built
#   before the HeiTuz rename keeps reading its own older folder, which this wrapper does not seed). It never overwrites a settings file; one whose
#   existingServer is not "attach" stops the wrapper. --no-seed-settings skips both the copy and that check.
# - Server: unless --allow-own-server, it stops when nothing listens on 127.0.0.1:<port> (the settings' port,
#   default 47333). Otherwise the app would start its own server from this package and stop it when its window
#   closes, and the box's clients would use that one meanwhile. Start the box's server first (imggen2-ensure).
# The environment is passed through otherwise unchanged; IMGGEN2_CONFIG_DIR is not set here, so the app reads the same
# ~/.heituz as the box's server.
set -euo pipefail
ROOT="${IMGGEN2_DESKTOP_ROOT:-$HOME/heituz-desktop-releases}"
APP="$ROOT/current"
EXE="$APP/heituz-desktop"
# A release built before the HeiTuz rename ships imggen2-desktop (a rollback can leave current on one).
[[ -x "$EXE" ]] || EXE="$APP/imggen2-desktop"
say() { echo "[run-desktop] $*" >&2; }
die() { echo "[run-desktop] $1" >&2; exit "${2:-1}"; }

# The kit folder, also when this script is reached through a symlink (~/bin/run-desktop.sh).
src="${BASH_SOURCE[0]}"
while [[ -L "$src" ]]; do
  dir="$(cd -P "$(dirname "$src")" && pwd)"
  src="$(readlink "$src")"
  [[ "$src" == /* ]] || src="$dir/$src"
done
here="$(cd -P "$(dirname "$src")" && pwd)"

seed=1; no_sandbox=0; own_server=0; args=()
for arg in "$@"; do
  case "$arg" in
    --no-seed-settings) seed=0 ;;
    --no-sandbox) no_sandbox=1 ;;
    --allow-own-server) own_server=1 ;;
    *) args+=("$arg") ;;
  esac
done
if [[ -n "${ELECTRON_DISABLE_SANDBOX+set}" ]]; then
  if [[ "$ELECTRON_DISABLE_SANDBOX" == "1" ]]; then
    no_sandbox=1
  else
    say "warning: ignoring ELECTRON_DISABLE_SANDBOX='$ELECTRON_DISABLE_SANDBOX' (only 1 turns the sandbox off); removed from the app's environment"
    unset ELECTRON_DISABLE_SANDBOX
  fi
fi

[[ -x "$EXE" ]] || die "no desktop release at $APP (install-desktop.sh, then switch-desktop.sh <version>)" 2
if [[ -z "${DISPLAY:-}" && -z "${WAYLAND_DISPLAY:-}" ]]; then
  die "no display: neither DISPLAY nor WAYLAND_DISPLAY is set. Run it inside the box's desktop session (or a VNC/xrdp session), or under xvfb-run for a headless check." 3
fi

if [[ $no_sandbox -eq 1 ]]; then
  export ELECTRON_DISABLE_SANDBOX=1
  args=(--no-sandbox ${args[@]+"${args[@]}"})
  say "warning: Chromium sandbox off (--no-sandbox / ELECTRON_DISABLE_SANDBOX=1 was asked for)"
else
  userns=1
  [[ "$(cat /proc/sys/kernel/unprivileged_userns_clone 2>/dev/null || echo 1)" == "0" ]] && userns=0
  [[ "$(cat /proc/sys/user/max_user_namespaces 2>/dev/null || echo 1)" == "0" ]] && userns=0
  [[ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null || echo 0)" == "1" ]] && userns=0
  helper="$APP/chrome-sandbox"
  suid=0
  if [[ -f "$helper" && "$(stat -c '%u %a' "$helper" 2>/dev/null || true)" == "0 4755" ]]; then suid=1; fi
  if [[ $userns -eq 0 && $suid -eq 0 ]]; then
    die "the Chromium sandbox cannot start: unprivileged user namespaces are off and $helper is not root-owned setuid. Fix one: sudo chown root:root '$helper' && sudo chmod 4755 '$helper' (redo after each install), or enable user namespaces (sysctl kernel.unprivileged_userns_clone=1). Only if you accept running without the sandbox: --no-sandbox." 4
  fi
fi

if command -v ldd >/dev/null 2>&1; then
  # ldd exits non-zero for a file that is not a dynamic executable; that must not end the script silently.
  missing="$( { ldd "$EXE" 2>/dev/null || true; } | awk '/not found/ {print $1}' | sort -u | tr '\n' ' ')"
  [[ -z "$missing" ]] || die "shared libraries missing for $EXE: $missing(install the apt packages listed in the HeiTuz Linux desktop install notes)" 5
fi

config="${XDG_CONFIG_HOME:-$HOME/.config}"
settings="$config/HeiTuz/desktop-settings.json"
if [[ $seed -eq 1 ]]; then
  preset="$here/desktop-settings.box.json"
  if [[ ! -e "$settings" ]]; then
    [[ -f "$preset" ]] || die "no settings preset at $preset; keep desktop-settings.box.json beside run-desktop.sh (or pass --no-seed-settings)" 6
    mkdir -p "$(dirname "$settings")"
    install -m 600 "$preset" "$settings"
    say "seeded $settings from $preset"
  fi
  grep -Eq '"existingServer"[[:space:]]*:[[:space:]]*"attach"' "$settings" \
    || die "$settings does not set \"existingServer\": \"attach\"; the app could offer to take over the box's server. Set it (as in $here/desktop-settings.box.json) or pass --no-seed-settings to run with it as it is." 6
else
  say "settings not checked (--no-seed-settings)"
fi

if [[ $own_server -eq 0 ]]; then
  port=47333
  if [[ -f "$settings" ]]; then
    found="$(grep -Eo '"port"[[:space:]]*:[[:space:]]*[0-9]+' "$settings" | grep -Eo '[0-9]+$' | head -n 1 || true)"
    [[ -z "$found" ]] || port="$found"
  fi
  if ! (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then
    die "no HeiTuz server listens on 127.0.0.1:$port. Start the box's server first (imggen2-ensure); otherwise the app would run its own server from this package until its window closes. --allow-own-server accepts that." 7
  fi
fi

exec "$EXE" ${args[@]+"${args[@]}"}
