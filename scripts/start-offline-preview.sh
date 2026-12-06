#!/bin/sh
# Explicit local development preview. No existing credential/config inheritance.
set -eu
preview_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
tools_root=$(dirname -- "$preview_root")/imggen2-baseline-tools
touch "$preview_root/.offline-preview-empty.env"
cd "$preview_root/desktop"
exec env -i \
  PATH="$tools_root/node_modules/.bin:/opt/homebrew/bin:/usr/bin:/bin" \
  TMPDIR=/tmp \
  IMGGEN2_OFFLINE_PREVIEW=1 \
  IMGGEN2_PREVIEW_VERIFY_WINDOW="${IMGGEN2_PREVIEW_VERIFY_WINDOW:-0}" \
  IMGGEN2_PREVIEW_VERIFY_RESTART="${IMGGEN2_PREVIEW_VERIFY_RESTART:-}" \
  IMGGEN2_CONFIG_DIR="$preview_root/.offline-preview-data" \
  IMGGEN2_PREVIEW_NODE=/opt/homebrew/bin/node \
  IMGGEN2_DISABLE_UPDATE_CHECK=1 \
  DOTENV_CONFIG_PATH="$preview_root/.offline-preview-empty.env" \
  /opt/homebrew/bin/node "$tools_root/node_modules/npm/bin/npm-cli.js" start
