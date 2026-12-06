#!/bin/sh
# Explicit isolated operator check; the normal server loader reads the local key.
set -eu
development_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
check_root="$development_root/.kie-connection-check"
mkdir -p "$check_root"
touch "$check_root/empty.env"
cd "$development_root"
exec env -i \
  PATH=/opt/homebrew/bin:/usr/bin:/bin \
  NODE_ENV=development \
  IMGGEN2_KIE_DEVELOPMENT=1 IMGGEN2_KIE_CONNECTION_CHECK=1 \
  IMGGEN2_HOST=127.0.0.1 IMGGEN2_PORT=34334 IMGGEN2_STRICT_PORT=1 \
  IMGGEN2_CONFIG_DIR="$check_root" \
  IMGGEN2_NO_OAUTH_PROXY=1 IMGGEN2_DISABLE_UPDATE_CHECK=1 \
  DOTENV_CONFIG_PATH="$check_root/empty.env" \
  /opt/homebrew/bin/node server.js
