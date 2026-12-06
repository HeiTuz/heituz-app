#!/bin/bash
# Run the studio e2e bundle (ui/playwright.studio.config.ts) as follows: a disposable copy under /private/tmp/imggen2-electron-restart-<name>/app, one fresh offline
# preview server per spec file (the API budget is per client per minute), and only the server this
# script started is stopped, by the pid that /api/health reports for that copy.
#   scripts/run-studio-e2e.sh [--name <copy-name>] [--logs <dir>] [--port <n>|auto] [--config <name>]
#                             [--reuse-build] [--list] [spec.ts ...]
#
#   --port <n>|auto  Port of the preview server (also IMGGEN2_E2E_PORT). Default 34334. `auto` claims a free port, so two runs can go
#                    at the same time. The port reaches the specs as IMGGEN2_E2E_PORT (ui/e2e/_origin.ts) and the config's baseURL.
#   --config <name>  `studio` (default) -> ui/playwright.studio.config.ts; `playwright.<name>.config.ts` or a file name under ui/ also work.
#                    Configs with their own webServer use that server; configs with a literal baseURL and no webServer (retouch) pin this script's server port.
#                    Only the studio config follows --port and IMGGEN2_E2E_PORT.
#   --reuse-build    Skip build:server and ui:build: copy the repository's own build outputs (server.js, ui/dist). Build first with
#                    scripts/isolated.sh npm run build:server && scripts/isolated.sh npm run ui:build.
#   --list           Print the specs that would run (testMatch with globs such as flow-*.spec.ts expanded) and exit.
# With no spec arguments it runs every testMatch entry; a glob that matches no file yet is skipped.
# Port 34333 (the user's desktop preview) is never touched. A fixed port that is busy makes the script refuse to run (exit 3).
# Use the installed Playwright and system Chrome; Node keeps the isolated network guard.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
name="studio-e2e-$$"
logs=""
port="${IMGGEN2_E2E_PORT:-34334}"
config_name="studio"
reuse_build=0
list_only=0
specs=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --name) name="$2"; shift 2 ;;
    --logs) logs="$2"; shift 2 ;;
    --port) port="$2"; shift 2 ;;
    --config) config_name="$2"; shift 2 ;;
    --reuse-build) reuse_build=1; shift ;;
    --list) list_only=1; shift ;;
    -h|--help) sed -n '2,19p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) echo "unknown option: $1" >&2; exit 2 ;;
    *) specs+=("$1"); shift ;;
  esac
done

case "$config_name" in
  *.ts) config_file="$(basename "$config_name")" ;;
  playwright.*.config) config_file="$config_name.ts" ;;
  *) config_file="playwright.$config_name.config.ts" ;;
esac
config_path="$repo/ui/$config_file"
[[ -f "$config_path" ]] || { echo "config not found: $config_path" >&2; exit 2; }

if [[ ${#specs[@]} -eq 0 ]]; then
  while IFS= read -r spec; do specs+=("$spec"); done < <(node "$repo/scripts/lib/studioSpecList.mjs" --config "$config_path" --dir "$repo/ui/e2e")
fi
# An empty list (bash 3.2 also dies on "${specs[@]}" under set -u) is a configuration problem: say so.
[[ ${#specs[@]} -gt 0 ]] || { echo "no spec found for $config_file" >&2; exit 2; }
if [[ $list_only -eq 1 ]]; then printf '%s\n' "${specs[@]}"; exit 0; fi

# A config with a literal baseURL (and no E2E_ORIGIN) decides the port itself: the server has to listen there.
pinned_port=""
if ! grep -q "E2E_ORIGIN" "$config_path" && ! grep -q "webServer:" "$config_path"; then
  pinned_port=$(sed -nE 's#.*baseURL:[[:space:]]*"http://127\.0\.0\.1:([0-9]+)".*#\1#p' "$config_path" | head -1)
fi
if [[ -n "$pinned_port" ]]; then
  if [[ "$port" != "34334" && "$port" != "$pinned_port" ]]; then
    echo "$config_file pins its server to port $pinned_port; --port/IMGGEN2_E2E_PORT does not reach it" >&2; exit 2
  fi
  port="$pinned_port"
fi

base="/private/tmp/imggen2-electron-restart-$name"
copy="$base/app"
logs="${logs:-$base-logs}"
server_pid=""
port_lock=""
port_lock_root="/private/tmp/imggen2-e2e-ports"

port_busy() { lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1; }

# `auto`: ask the OS for a free port, then claim it with an atomic mkdir so a second run that gets the same number a moment later
# moves on. A claim whose pid is gone is stale and is taken over.
claim_port() {
  mkdir -p "$port_lock_root"
  local attempt candidate lock owner
  for attempt in $(seq 1 40); do
    candidate=$(node -e 'const s=require("net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')
    lock="$port_lock_root/$candidate"
    if [[ -d "$lock" ]]; then
      owner=$(cat "$lock/pid" 2>/dev/null || true)
      if [[ -n "$owner" ]] && kill -0 "$owner" 2>/dev/null; then continue; fi
      rm -rf "$lock"
    fi
    if mkdir "$lock" 2>/dev/null; then
      echo "$$" > "$lock/pid"
      if port_busy "$candidate"; then rm -rf "$lock"; continue; fi
      port_lock="$lock"
      port="$candidate"
      return 0
    fi
  done
  echo "could not claim a free port" >&2
  return 1
}

stop_server() {
  [[ -z "$server_pid" ]] && return 0
  kill "$server_pid" 2>/dev/null || true
  wait "$server_pid" 2>/dev/null || true
  server_pid=""
}

cleanup() {
  stop_server
  [[ -n "$port_lock" ]] && rm -rf "$port_lock"
  rm -rf "$base"
}
trap cleanup EXIT

if [[ "$port" == "auto" ]]; then
  claim_port
elif [[ ! "$port" =~ ^[0-9]+$ ]]; then
  echo "--port must be a number or auto: $port" >&2; exit 2
elif port_busy "$port"; then
  echo "port $port is busy; refusing to start" >&2; exit 3
fi

if [[ $reuse_build -eq 1 ]]; then
  for artifact in server.js ui/dist/index.html; do
    [[ -f "$repo/$artifact" ]] || { echo "--reuse-build needs $artifact; run scripts/isolated.sh npm run build:server and npm run ui:build first" >&2; exit 2; }
  done
  stale=$(find "$repo/ui/src" -type f -newer "$repo/ui/dist/index.html" -print -quit 2>/dev/null || true)
  [[ -n "$stale" ]] && echo "warning: ui/dist is older than $stale; --reuse-build runs the old UI" >&2
  stale_server=$(find "$repo/lib" "$repo/routes" "$repo/shared" "$repo/server.ts" "$repo/config.ts" -type f -name '*.ts' ! -name '*.d.ts' -newer "$repo/server.js" -print -quit 2>/dev/null || true)
  [[ -n "$stale_server" ]] && echo "warning: server.js is older than $stale_server; --reuse-build runs the old server (build:server first)" >&2
  ui_excludes=()
else
  ui_excludes=(--exclude ui/dist)
fi

mkdir -p "$copy" "$logs"
rsync -a --exclude .git --exclude output --exclude node_modules --exclude ui/node_modules \
  --exclude .offline-preview-data --exclude .claude ${ui_excludes[@]+"${ui_excludes[@]}"} "$repo/" "$copy/"
ln -s "$repo/node_modules" "$copy/node_modules"
ln -s "$repo/ui/node_modules" "$copy/ui/node_modules"
printf 'temporary-offline-test\n' > "$copy/.restart-fixture-owned"
if [[ $reuse_build -eq 0 ]]; then
  (cd "$copy" && ./scripts/isolated.sh npm run build:server >"$logs/build-server.log" 2>&1)
  (cd "$copy" && ./scripts/isolated.sh npm run ui:build >"$logs/ui-build.log" 2>&1)
fi
echo "port $port, ${#specs[@]} spec(s), config $config_file$([[ $reuse_build -eq 1 ]] && echo ', reusing the build')" >&2

wait_health() {
  local attempt body
  for attempt in $(seq 1 120); do
    if ! kill -0 "$server_pid" 2>/dev/null; then echo "server exited early" >&2; return 1; fi
    body=$(curl -fsS "http://127.0.0.1:$port/api/health" 2>/dev/null || true)
    if [[ "$body" == *'"app":"imggen2"'* && "$body" == *"\"root\":\"$copy\""* ]]; then return 0; fi
    sleep 0.25
  done
  echo "server did not become healthy" >&2
  return 1
}

failed=0
for spec in "${specs[@]}"; do
  if port_busy "$port"; then echo "port $port is busy before $spec; stopping" >&2; exit 3; fi
  log_name="${spec//\//_}"
  rm -rf "$copy/.offline-preview-data"
  mkdir -p "$copy/.offline-preview-data/generated"
  (cd "$copy" && exec ./scripts/isolated.sh env IMGGEN2_OFFLINE_PREVIEW=1 \
    IMGGEN2_CONFIG_DIR="$copy/.offline-preview-data" IMGGEN2_PORT="$port" node server.js) \
    >"$logs/server-$log_name.log" 2>&1 &
  server_pid=$!
  wait_health
  set +e
  # IMGGEN2_CAPTURE_DIR (a folder a spec may keep pictures in, ui/e2e/ui-runplan-variants.spec.ts) is the one variable that is let through the clean environment.
  "$copy/scripts/isolated.sh" env IMGGEN2_E2E_PORT="$port" ${IMGGEN2_CAPTURE_DIR:+IMGGEN2_CAPTURE_DIR="$IMGGEN2_CAPTURE_DIR"} bash -c \
    'cd "$1/ui" && ./node_modules/.bin/playwright test -c "$3" "$2"' _ "$copy" "$spec" "$config_file" >"$logs/$log_name.log" 2>&1
  code=$?
  set -e
  summary=$(grep -E '^\s+[0-9]+ (passed|failed|flaky|skipped|did not run)' "$logs/$log_name.log" | tr -s ' ' | tr '\n' ' ' || true)
  [[ -z "$summary" ]] && summary=$(grep -m1 -E 'No tests found|Error:' "$logs/$log_name.log" || true)
  echo "$spec exit=$code $summary"
  [[ $code -ne 0 ]] && failed=1
  if [[ -d "$copy/output/playwright/studio-tests" ]]; then
    mkdir -p "$logs/artifacts/$log_name"
    cp -R "$copy/output/playwright/studio-tests/." "$logs/artifacts/$log_name/"
  fi
  stop_server
done
echo "logs: $logs"
exit "$failed"
