#!/bin/bash
# Run a command with a throwaway HOME and no inherited environment (credentials, provider
# keys, IMGGEN2_* overrides). Use it for every npm command and test run in this repository:
#   scripts/isolated.sh npm test
# Node processes preload scripts/no-external-network.mjs, which refuses every non-loopback
# TCP connection, so a test can never reach a real provider or login service. No proxy or
# credential variable is set, so policy code that inspects them behaves as in normal use.
# IMGGEN2_NO_DEFAULT_SERVER=1 stops the CLI from falling back to localhost:47333 (the installed app's
# real server) when an advertised test server is slow, and the preload refuses connections to that port.
# Set IMGGEN2_ALLOW_NETWORK=1 only for commands that must download (e.g. npm ci).
# Set IMGGEN2_ISOLATED_GUI=1 only to open a window (a desktop check on Linux): the display variables DISPLAY, WAYLAND_DISPLAY,
# XDG_RUNTIME_DIR and XAUTHORITY (the X cookie usually sits in the real HOME, which the throwaway HOME hides) are passed on when
# they are set. The HOME is still the throwaway one and the network preload still applies, but the run is no longer a clean first
# start: with XDG_RUNTIME_DIR the app finds the real user's session bus ($XDG_RUNTIME_DIR/bus) and what hangs off it (the keyring,
# sound, portals), and XAUTHORITY hands it the real X cookie. Use it to look at a window, not to test a fresh profile's secrets.
set -euo pipefail
home=$(mktemp -d "${TMPDIR:-/tmp}/imggen2-home-XXXXXX")
repo=$(cd "$(dirname "$0")/.." && pwd)
# Rust 의존성은 저장소 전용 캐시를 사용한다. 사용자 cargo 설정과 인증 파일은 읽지 않는다.
# 최초 준비: scripts/isolated.sh env CARGO_NET_OFFLINE=false cargo fetch --locked --manifest-path native/retouch-core/Cargo.toml
network=(NODE_OPTIONS="--import=$repo/scripts/no-external-network.mjs")
if [[ "${IMGGEN2_ALLOW_NETWORK:-}" == "1" ]]; then network=(); fi
gui=()
if [[ "${IMGGEN2_ISOLATED_GUI:-}" == "1" ]]; then
  for name in DISPLAY WAYLAND_DISPLAY XDG_RUNTIME_DIR XAUTHORITY; do
    if [[ -n "${!name:-}" ]]; then gui+=("$name=${!name}"); fi
  done
fi
# The throwaway HOME goes when nothing holds it any more: descriptor 9 (it replaces any fd 9 the caller passed) is inherited by
# the command (exec keeps its pid, exit status, signals, stdin and process group exactly as before), and the reader sees end of
# file once the command and every process that inherited it have ended. The reader ignores HUP and TERM so a signal to the whole
# process group (a closed terminal, timeout) still leaves it to clean up; only a group-wide KILL leaves the HOME behind. The
# reader keeps stdout/stderr: a caller that reads them to the end has the HOME removed by then, one that only waits may not yet.
exec 9> >(trap '' HUP TERM; cat >/dev/null; rm -rf "$home")
exec env -i PATH="$PATH" HOME="$home" CARGO_HOME="$repo/output/retouch-cargo" CARGO_NET_OFFLINE=true IMGGEN2_NO_DEFAULT_SERVER=1 TMPDIR="$home" LANG="${LANG:-en_US.UTF-8}" ${network[@]+"${network[@]}"} ${gui[@]+"${gui[@]}"} "$@"
