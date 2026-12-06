#!/usr/bin/env bash
# Build the HeiTuz engine harness (Release, preview mode) for a USB-connected iPhone, install
# it and launch it. Usage:
#   scripts/run-mobile-ios-device.sh [--device <udid>]
# Without --device the first connected (wired, paired) iPhone is used. Prebuild and pod install
# only run when mobile/engine-harness/ios is missing or older than its inputs.
set -euo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd)"
harness="$repo/mobile/engine-harness"
ios_dir="$harness/ios"
scheme="HeiTuzEngineHarness"
bundle_id="com.heituz.engineharness"
team="35RZ2F8AP6"
cloud_url="https://heituz-cloud.203.0.113.10.sslip.io"
derived="$ios_dir/build-device"
app_path="$derived/Build/Products/Release-iphoneos/$scheme.app"
device=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --device)
      [[ $# -ge 2 ]] || { echo "--device 뒤에 기기 UDID를 입력해 주세요." >&2; exit 2; }
      device="$2"
      shift 2
      ;;
    -h|--help)
      sed -n '2,6p' "$0"
      exit 0
      ;;
    *)
      echo "알 수 없는 옵션: $1 (사용법: $0 [--device <udid>])" >&2
      exit 2
      ;;
  esac
done

first_connected_device() {
  local json
  json="$(mktemp "${TMPDIR:-/tmp}/heituz-devices-XXXXXX")"
  xcrun devicectl list devices --json-output "$json" >/dev/null 2>&1 || true
  python3 - "$json" <<'PY'
import json, sys
try:
    devices = json.load(open(sys.argv[1])).get("result", {}).get("devices", [])
except Exception:
    devices = []
for item in devices:
    hardware = item.get("hardwareProperties", {})
    connection = item.get("connectionProperties", {})
    if hardware.get("platform") != "iOS":
        continue
    if connection.get("transportType") != "wired" or connection.get("pairingState") != "paired":
        continue
    print(hardware.get("udid") or item.get("identifier", ""))
    break
PY
  rm -f "$json"
}

ios_is_stale() {
  [[ -d "$ios_dir/$scheme.xcworkspace" && -f "$ios_dir/Podfile.lock" ]] || return 0
  local input
  for input in "$harness/app.json" "$harness/package.json" "$harness"/plugins/*.cjs \
    "$repo/mobile/modules/retouch-bridge/HeituzRetouchBridge.podspec"; do
    [[ "$input" -nt "$ios_dir/Podfile.lock" ]] && return 0
  done
  return 1
}

if [[ -z "$device" ]]; then
  device="$(first_connected_device)"
fi
if [[ -z "$device" ]]; then
  echo "USB로 연결된 iPhone이 없어요. 케이블 연결, 잠금 해제, '이 컴퓨터 신뢰'를 확인한 뒤 다시 실행해 주세요." >&2
  echo "(특정 기기는 --device <udid> 로 지정할 수 있어요. 목록: xcrun devicectl list devices)" >&2
  exit 1
fi
echo "대상 기기: $device"

if ios_is_stale; then
  echo "ios/ 프로젝트가 없거나 오래됐어요. prebuild와 pod install을 실행해요."
  (cd "$repo" && IMGGEN2_ALLOW_NETWORK=1 scripts/isolated.sh npm --prefix mobile/engine-harness run prebuild:ios)
fi

(
  cd "$ios_dir"
  EXPO_PUBLIC_HEITUZ_PREVIEW=1 \
  EXPO_PUBLIC_HEITUZ_CLOUD_URL="$cloud_url" \
  xcodebuild -workspace "$scheme.xcworkspace" -scheme "$scheme" \
    -configuration Release -destination "id=$device" \
    -derivedDataPath "$derived" \
    CODE_SIGN_STYLE=Automatic DEVELOPMENT_TEAM="$team" \
    -allowProvisioningUpdates -allowProvisioningDeviceRegistration build
)

[[ -d "$app_path" ]] || { echo "빌드 결과를 찾지 못했어요: $app_path" >&2; exit 1; }
xcrun devicectl device install app --device "$device" "$app_path"
xcrun devicectl device process launch --device "$device" --terminate-existing "$bundle_id"
