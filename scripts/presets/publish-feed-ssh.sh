#!/bin/bash
# Uploads an exported preset feed folder (feed.json + thumbs/) to a static HTTPS host over SSH (rsync).
# Used for the Oracle host until the feed moves to R2.
#
#   scripts/presets/publish-feed-ssh.sh --dir <feed folder> [--host oracle-free] [--dest <remote dir>] [--prune] [--yes]
#
#   --dir    the folder scripts/presets/export-threads-feed.mjs wrote (required). Only read.
#   --host   ssh host alias; default oracle-free.
#   --dest   remote folder that the web server serves as /preset-feed/; default /data/heituz-feed/public/preset-feed.
#   --prune  after feed.json is in place, delete remote thumbs/*.webp that the folder no longer has. Off by default.
#   --yes    really upload. Without it the script runs rsync --dry-run (it connects to list the remote side, writes nothing).
#
# Order matches publish-feed-r2.mjs: thumbnails first, feed.json last (rsync writes a temp file and renames it, so a
# reader never sees a half-written feed.json), prune only after the new feed.json is live. Run it from a normal shell:
# scripts/isolated.sh refuses non-loopback connections on purpose.
set -euo pipefail

usage() { echo "usage: publish-feed-ssh.sh --dir <feed folder> [--host oracle-free] [--dest <remote dir>] [--prune] [--yes]" >&2; exit 2; }

feed_dir=""; host="oracle-free"; dest="/data/heituz-feed/public/preset-feed"; prune=0; execute=0
while [ $# -gt 0 ]; do
  case "$1" in
    --dir) feed_dir="${2:-}"; shift 2 ;;
    --host) host="${2:-}"; shift 2 ;;
    --dest) dest="${2:-}"; shift 2 ;;
    --prune) prune=1; shift ;;
    --yes) execute=1; shift ;;
    *) usage ;;
  esac
done
[ -n "$feed_dir" ] && [ -n "$host" ] && [ -n "$dest" ] || usage
[ -f "$feed_dir/feed.json" ] && [ -d "$feed_dir/thumbs" ] || { echo "not a feed folder (needs feed.json and thumbs/): $feed_dir" >&2; exit 2; }
if find "$feed_dir/thumbs" -type f ! -name '*.webp' | grep -q .; then
  echo "thumbs/ holds a file that is not .webp; refusing to upload" >&2; exit 2
fi

opts=(-rt --itemize-changes)
if [ "$execute" = 1 ]; then
  echo "uploading to $host:$dest"
  ssh -o BatchMode=yes "$host" "mkdir -p '$dest/thumbs'"
else
  opts+=(--dry-run)
  echo "dry run (nothing is written) for $host:$dest"
fi

rsync "${opts[@]}" "$feed_dir/thumbs/" "$host:$dest/thumbs/"
# rsync keeps the source modes: a thumbnail made 600 is a 403 on the host, and the app drops a whole refresh over one unreadable thumbnail.
if [ "$execute" = 1 ]; then ssh -o BatchMode=yes "$host" "chmod -R a+rX '$dest/thumbs'"; fi
rsync "${opts[@]}" "$feed_dir/feed.json" "$host:$dest/feed.json"
if [ "$prune" = 1 ]; then
  rsync "${opts[@]}" --delete --include='*.webp' --exclude='*' "$feed_dir/thumbs/" "$host:$dest/thumbs/"
fi
echo "done"
