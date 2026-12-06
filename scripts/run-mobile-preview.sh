#!/usr/bin/env bash
set -euo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd)"
device="${HEITUZ_PREVIEW_SIMULATOR:-3D2588F8-FA64-405A-83E0-E523D7EEADBB}"
bundle=com.heituz.engineharness
port=8191
url="http://127.0.0.1:$port"

xcrun simctl bootstatus "$device" -b
if ! xcrun simctl get_app_container "$device" "$bundle" app >/dev/null 2>&1; then
  printf '%s\n' '이 시뮬레이터에 HeiTuz 시험 앱이 없습니다. 연결할 시뮬레이터를 확인해 주세요.' >&2
  exit 1
fi
if lsof -nP "-iTCP:$port" -sTCP:LISTEN >/dev/null 2>&1; then
  printf '%s\n' 'HeiTuz 화면을 여는 데 쓰는 포트가 이미 사용 중입니다. 앞서 연 터미널에서 Control+C를 눌러 주세요.' >&2
  exit 1
fi

cd "$repo/mobile/engine-harness"
"$repo/scripts/isolated.sh" env EXPO_OFFLINE=1 EXPO_NO_TELEMETRY=1 EXPO_PUBLIC_HEITUZ_PREVIEW=1 \
  EXPO_PUBLIC_HEITUZ_SUBSCRIPTION="${HEITUZ_PREVIEW_SUBSCRIPTION:-none}" \
  EXPO_PUBLIC_HEITUZ_CAPTURE_AUDIT="${HEITUZ_PREVIEW_CAPTURE_AUDIT:-0}" \
  EXPO_PUBLIC_HEITUZ_ALBUM_FIXTURE="${HEITUZ_PREVIEW_ALBUM_FIXTURE:-0}" \
  EXPO_PUBLIC_HEITUZ_EDITOR_DELAY_MS="${HEITUZ_PREVIEW_EDITOR_DELAY_MS:-0}" \
  EXPO_PUBLIC_HEITUZ_SLOW_TRIAL="${HEITUZ_PREVIEW_SLOW_TRIAL:-0}" \
  EXPO_PUBLIC_HEITUZ_FEED_OFFLINE="${HEITUZ_PREVIEW_FEED_OFFLINE:-0}" \
  node node_modules/expo/bin/cli start --dev-client --localhost --port "$port" </dev/null &
metro_pid=$!
app_started=false

close_preview() {
  if [[ "$app_started" == true ]]; then
    xcrun simctl terminate "$device" "$bundle" >/dev/null 2>&1 || true
  fi
  kill -TERM "$metro_pid" 2>/dev/null || true
  wait "$metro_pid" 2>/dev/null || true
}
trap close_preview EXIT
trap 'exit 0' INT TERM

for ((attempt=0; attempt<80; ++attempt)); do
  if curl --noproxy '*' --fail --silent --max-time 1 "$url/status" >/dev/null; then
    break
  fi
  kill -0 "$metro_pid" 2>/dev/null || exit 1
  sleep 0.25
done
curl --noproxy '*' --fail --silent --max-time 1 "$url/status" >/dev/null

xcrun simctl spawn "$device" defaults write "$bundle" EXDevMenuShowFloatingActionButton -bool false
xcrun simctl launch --terminate-running-process "$device" "$bundle" --initialUrl "$url"
app_started=true
developer="$(xcode-select -p)"
simulator="$developer/Applications/Simulator.app"
device_hub="$developer/../Applications/DeviceHub.app"
if [[ -d "$simulator" ]]; then
  open -a "$simulator" --args -CurrentDeviceUDID "$device"
elif [[ -d "$device_hub" ]]; then
  open -a "$device_hub"
fi
printf '%s\n' 'HeiTuz 시험 앱을 열었습니다. 끝낼 때 이 터미널에서 Control+C를 누르세요.'
wait "$metro_pid"
