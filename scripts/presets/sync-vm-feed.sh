#!/bin/bash
# Export confirmed posts, then publish thumbnails before the atomic feed replacement.
# Usage: sync-vm-feed.sh <threads-root> <feed-dir> <node-binary> [--overrides-dir <dir>] [--min-count <n>] [--local-only]
#        sync-vm-feed.sh --base-feed <published-feed-dir> <feed-dir> <node-binary> (--prompts-dir <dir> | --overrides-dir <dir>) [--min-count <n>] [--local-only]
# Before anything is uploaded, scripts/presets/feed-count-guard.mjs stops the upload (exit 3/4/5, nothing sent) when the new feed has
# fewer presets than the live feed.json or --min-count, or when no usable count (1 or more) can be had. The live count is read with
# one GET of the hosted feed.json (IMGGEN2_PRESET_FEED_LIVE_URL, else the default hosted address); --min-count replaces that GET.
# --local-only stops after the export and the health check, before the guard, and never uploads or reads the hosted feed. A drop
# that is meant (a run taken out on purpose) goes out with --min-count <the new count>. --min-count must be a whole number (exit 2).
# Right after the export (daily export from runs only) scripts/presets/feed-health-check.mjs runs: a preset without framing/people
# stops everything (exit 6, nothing uploaded); a published run left out for a prompt/title/model-label reason does not stop the
# upload, but the script exits 7 after it (and with --local-only) so the caller (threads-daily preset_feed_sync.py, after posting)
# reports it. Posting is never retried for this.
# Set IMGGEN2_PRESET_FEED_OVERRIDES_DIR in the scheduled job to apply the same directory every day.
set -euo pipefail
repo=$(cd "$(dirname "$0")/../.." && pwd)
mode=--source
if [[ "${1:-}" == --base-feed ]]; then
  mode=--base-feed
  shift
fi
source_dir="${1:?source directory required}"
feed_dir="${2:?feed directory required}"
node="${3:?node binary required}"
shift 3
args=("$mode" "$source_dir" --out "$feed_dir" --json)
# Seedream runs go out as the MPW Seedream ModelArk paragraph (lib/presetFeed/seedreamPolish.ts).
if [[ "$mode" == --source ]]; then args+=(--seedream-mpw); fi
if [[ "${1:-}" == --overrides-dir || ( "$mode" == --base-feed && "${1:-}" == --prompts-dir ) ]]; then
  args+=("$1" "${2:?override directory required}")
  shift 2
fi
min_count=()
if [[ "${1:-}" == --min-count ]]; then
  [[ $# -ge 2 && "$2" =~ ^[0-9]{1,6}$ ]] || { echo "--min-count must be a whole number, got '${2-}'" >&2; exit 2; }
  min_count=(--min-count "$2")
  shift 2
fi
local_only=0
if [[ "${1:-}" == --local-only ]]; then
  local_only=1
  shift
fi
[[ $# == 0 ]] || { echo "Unexpected arguments: $*" >&2; exit 2; }
summary=$(mktemp "${TMPDIR:-/tmp}/preset-feed-summary.XXXXXX")
trap 'rm -f "$summary"' EXIT
"$node" "$repo/scripts/presets/export-threads-feed.mjs" "${args[@]}" | tee "$summary"
health=0
# Only the daily export from runs is checked; --base-feed only swaps prompts in an already published feed.
if [[ "$mode" == --source ]]; then
  "$node" "$repo/scripts/presets/feed-health-check.mjs" --feed "$feed_dir/feed.json" --summary "$summary" || health=$?
fi
if [[ "$health" != 0 && "$health" != 7 ]]; then exit "$health"; fi
if [[ "$local_only" == 1 ]]; then exit "$health"; fi
"$node" "$repo/scripts/presets/feed-count-guard.mjs" --feed "$feed_dir/feed.json" ${min_count[@]+"${min_count[@]}"}
host=oracle-free
dest=/data/heituz-feed/public/preset-feed
ssh -o BatchMode=yes -o ConnectTimeout=15 "$host" "mkdir -p '$dest/thumbs'"
tar -C "$feed_dir" -czf - thumbs | ssh -o BatchMode=yes -o ConnectTimeout=15 "$host" "tar -xzf - -C '$dest' && chmod -R a+rX '$dest/thumbs'"
pending="feed.json.pending-$$"
scp -q -o BatchMode=yes -o ConnectTimeout=15 "$feed_dir/feed.json" "$host:$dest/$pending"
ssh -o BatchMode=yes -o ConnectTimeout=15 "$host" "mv '$dest/$pending' '$dest/feed.json'"
echo "preset feed published"
exit "$health"
