#!/bin/sh
set -eu
fixture_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
fixture_profile="${IMGGEN2_CREDIT_FIXTURE_PROFILE:-default}"
case "$fixture_profile" in
  default) fixture_data="$fixture_root/.credit-fixture-data"; fixture_default_port=34335 ;;
  test-budget) fixture_data="$fixture_root/.credit-fixture-test-data"; fixture_default_port=34337 ;;
  *) echo 'CREDIT_FIXTURE_PROFILE_REQUIRED' >&2; exit 1 ;;
esac
mkdir -p "$fixture_data"
touch "$fixture_data/empty.env"
cd "$fixture_root"
exec env -i PATH=/opt/homebrew/bin:/usr/bin:/bin NODE_ENV=development \
  IMGGEN2_CREDIT_FIXTURE=1 IMGGEN2_CREDIT_FIXTURE_PROFILE="$fixture_profile" IMGGEN2_CREDIT_FIXTURE_BALANCE="${IMGGEN2_CREDIT_FIXTURE_BALANCE:-30}" IMGGEN2_HOST=127.0.0.1 IMGGEN2_PORT="${IMGGEN2_CREDIT_FIXTURE_PORT:-$fixture_default_port}" IMGGEN2_STRICT_PORT=1 IMGGEN2_LOG_LEVEL=silent \
  IMGGEN2_CONFIG_DIR="$fixture_data" IMGGEN2_NO_OAUTH_PROXY=1 IMGGEN2_DISABLE_UPDATE_CHECK=1 \
  IMGGEN2_CREDIT_FIXTURE_POLICY="${IMGGEN2_CREDIT_FIXTURE_POLICY:-kie-development}" \
  IMGGEN2_CREDIT_FIXTURE_PRICING="${IMGGEN2_CREDIT_FIXTURE_PRICING:-configured}" \
  DOTENV_CONFIG_PATH="$fixture_data/empty.env" /opt/homebrew/bin/node server.js
