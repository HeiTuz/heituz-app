#!/usr/bin/env bash
set -euo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd)"
package="com.heituz.engineharness"
metro_port=8081
cloud_port=8231
metro_url="http://127.0.0.1:$metro_port"
cloud_url="http://127.0.0.1:$cloud_port"

if ! command -v adb >/dev/null 2>&1; then
  printf '%s\n' 'adb 명령을 찾을 수 없습니다. Android 플랫폼 도구를 설치하고 PATH에 추가해 주세요.' >&2
  exit 1
fi

select_android_device() {
  if [[ -n "${HEITUZ_ANDROID_DEVICE:-}" ]]; then
    printf '%s\n' "$HEITUZ_ANDROID_DEVICE"
    return 0
  fi
  local first_physical=""
  local first_any=""
  while IFS=$'\t' read -r serial state; do
    [[ "$state" == "device" ]] || continue
    if [[ -z "$first_any" ]]; then
      first_any="$serial"
    fi
    if [[ "$serial" != emulator-* && -z "$first_physical" ]]; then
      first_physical="$serial"
    fi
  done < <(adb devices | tail -n +2)
  if [[ -n "$first_physical" ]]; then
    printf '%s\n' "$first_physical"
    return 0
  fi
  if [[ -n "$first_any" ]]; then
    printf '%s\n' "$first_any"
    return 0
  fi
  return 1
}

device="$(select_android_device)" || {
  printf '%s\n' '연결된 온라인 Android 기기 또는 에뮬레이터가 없습니다. USB 디버깅 연결 후 다시 실행해 주세요.' >&2
  exit 1
}

debug_apk="$repo/mobile/engine-harness/android/app/build/outputs/apk/debug/app-debug.apk"
installed=false
if adb -s "$device" shell pm path "$package" >/dev/null 2>&1; then
  installed=true
fi

if [[ "$installed" == false ]] || ! adb -s "$device" shell dumpsys package "$package" | grep -q DEBUGGABLE; then
  if [[ -f "$debug_apk" ]]; then
    if [[ "$installed" == true ]]; then
      printf '%s\n' "기기($device)에 릴리스(비디버그) APK가 설치되어 있어 개발용 app-debug.apk를 설치합니다."
    else
      printf '%s\n' "기기($device)에 개발용 app-debug.apk를 설치합니다."
    fi
    adb -s "$device" install -r "$debug_apk"
  elif [[ "$installed" == true ]]; then
    printf '%s\n' "기기($device)에 릴리스(비디버그) APK가 설치되어 있어 Metro에 연결할 수 없습니다." >&2
    printf '%s\n' "먼저 mobile/engine-harness/android에서 ./gradlew :app:assembleDebug로 app-debug.apk를 빌드해 주세요." >&2
    exit 1
  else
    printf '%s\n' "기기($device)에 HeiTuz 시험 앱($package)이 설치되어 있지 않습니다. 먼저 app-debug.apk를 빌드·설치해 주세요." >&2
    exit 1
  fi
fi

for busy_port in "$metro_port" "$cloud_port"; do
  if lsof -nP "-iTCP:$busy_port" -sTCP:LISTEN >/dev/null 2>&1; then
    printf '%s\n' "포트 $busy_port 이(가) 이미 사용 중입니다. 앞서 실행한 개발 터미널에서 Control+C를 눌러 종료해 주세요." >&2
    exit 1
  fi
done

use_real_kie="${HEITUZ_LOCAL_USE_REAL_KIE:-0}"
fetch_feed="${HEITUZ_LOCAL_FETCH_FEED:-0}"
if [[ "$use_real_kie" == "1" && -z "${IMGGEN2_CLOUD_KIE_KEY:-}" ]]; then
  printf '%s\n' 'HEITUZ_LOCAL_USE_REAL_KIE=1 모드에서는 IMGGEN2_CLOUD_KIE_KEY 환경 변수가 필요합니다.' >&2
  exit 1
fi

cloud_pid=""
metro_pid=""
reversed=false

cleanup() {
  if [[ -n "$metro_pid" ]]; then
    kill -TERM "$metro_pid" 2>/dev/null || true
    wait "$metro_pid" 2>/dev/null || true
  fi
  if [[ -n "$cloud_pid" ]]; then
    kill -TERM "$cloud_pid" 2>/dev/null || true
    wait "$cloud_pid" 2>/dev/null || true
  fi
  if [[ "$reversed" == true ]]; then
    adb -s "$device" reverse --remove "tcp:$metro_port" >/dev/null 2>&1 || true
    adb -s "$device" reverse --remove "tcp:$cloud_port" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT
trap 'exit 0' INT TERM

adb -s "$device" reverse "tcp:$metro_port" "tcp:$metro_port" >/dev/null
adb -s "$device" reverse "tcp:$cloud_port" "tcp:$cloud_port" >/dev/null
reversed=true

cloud_env=()
[[ -n "${HEITUZ_LOCAL_STYLE_FEED:-}" ]] && cloud_env+=("HEITUZ_LOCAL_STYLE_FEED=$HEITUZ_LOCAL_STYLE_FEED")
[[ "$fetch_feed" == "1" ]] && cloud_env+=("HEITUZ_LOCAL_FETCH_FEED=1")
[[ "$use_real_kie" == "1" ]] && cloud_env+=("HEITUZ_LOCAL_USE_REAL_KIE=1" "IMGGEN2_CLOUD_KIE_KEY=$IMGGEN2_CLOUD_KIE_KEY")
[[ -n "${HEITUZ_LOCAL_FIRST_JOB_DELAY_MS:-}" ]] && cloud_env+=("HEITUZ_LOCAL_FIRST_JOB_DELAY_MS=$HEITUZ_LOCAL_FIRST_JOB_DELAY_MS")
[[ -n "${HEITUZ_LOCAL_BODY_JOB_DELAY_MS:-}" ]] && cloud_env+=("HEITUZ_LOCAL_BODY_JOB_DELAY_MS=$HEITUZ_LOCAL_BODY_JOB_DELAY_MS")

allow_network=0
if [[ "$fetch_feed" == "1" || "$use_real_kie" == "1" ]]; then
  allow_network=1
fi

cd "$repo"
if [[ "$allow_network" == "1" ]]; then
  IMGGEN2_ALLOW_NETWORK=1 "$repo/scripts/isolated.sh" env ${cloud_env[@]+"${cloud_env[@]}"} \
    node --import tsx "$repo/scripts/mobile-local-cloud.ts" "$cloud_port" </dev/null &
else
  "$repo/scripts/isolated.sh" env ${cloud_env[@]+"${cloud_env[@]}"} \
    node --import tsx "$repo/scripts/mobile-local-cloud.ts" "$cloud_port" </dev/null &
fi
cloud_pid=$!

for ((attempt=0; attempt<80; ++attempt)); do
  if curl --noproxy '*' --fail --silent --max-time 1 "$cloud_url/health" >/dev/null; then
    break
  fi
  kill -0 "$cloud_pid" 2>/dev/null || exit 1
  sleep 0.25
done
curl --noproxy '*' --fail --silent --max-time 1 "$cloud_url/health" >/dev/null

cd "$repo/mobile/engine-harness"
"$repo/scripts/isolated.sh" env EXPO_OFFLINE=1 EXPO_NO_TELEMETRY=1 \
  EXPO_PUBLIC_HEITUZ_PREVIEW=1 \
  EXPO_PUBLIC_HEITUZ_LOCAL_CLOUD_URL="$cloud_url" \
  EXPO_PUBLIC_HEITUZ_SUBSCRIPTION="${HEITUZ_PREVIEW_SUBSCRIPTION:-none}" \
  EXPO_PUBLIC_HEITUZ_CAPTURE_AUDIT="${HEITUZ_PREVIEW_CAPTURE_AUDIT:-0}" \
  EXPO_PUBLIC_HEITUZ_ALBUM_FIXTURE="${HEITUZ_PREVIEW_ALBUM_FIXTURE:-0}" \
  EXPO_PUBLIC_HEITUZ_EDITOR_DELAY_MS="${HEITUZ_PREVIEW_EDITOR_DELAY_MS:-0}" \
  EXPO_PUBLIC_HEITUZ_SLOW_TRIAL="${HEITUZ_PREVIEW_SLOW_TRIAL:-0}" \
  EXPO_PUBLIC_HEITUZ_FEED_OFFLINE="${HEITUZ_PREVIEW_FEED_OFFLINE:-0}" \
  node node_modules/expo/bin/cli start --dev-client --localhost --port "$metro_port" </dev/null &
metro_pid=$!

for ((attempt=0; attempt<80; ++attempt)); do
  if curl --noproxy '*' --fail --silent --max-time 1 "$metro_url/status" >/dev/null; then
    break
  fi
  kill -0 "$metro_pid" 2>/dev/null || exit 1
  sleep 0.25
done
curl --noproxy '*' --fail --silent --max-time 1 "$metro_url/status" >/dev/null

adb -s "$device" shell am start -W -n "$package/.MainActivity" >/dev/null

mode_label="0원 로컬 대역 (외부 요청 차단)"
if [[ "$use_real_kie" == "1" ]]; then
  mode_label="실제 KIE AI 생성 (유료 외부 API 활성화)"
fi

printf '%s\n' "HeiTuz Android 개발 환경을 실행했습니다."
printf '  대상 기기 : %s\n' "$device"
printf '  Metro     : %s\n' "$metro_url"
printf '  로컬 서버 : %s (%s)\n' "$cloud_url" "$mode_label"
printf '  스타일 피드 자동 불러오기: HEITUZ_LOCAL_FETCH_FEED=1 scripts/run-mobile-android-dev.sh\n'
printf '  실제 KIE AI 생성 시험   : HEITUZ_LOCAL_USE_REAL_KIE=1 IMGGEN2_CLOUD_KIE_KEY=... scripts/run-mobile-android-dev.sh\n'
printf '%s\n' '종료하려면 이 터미널에서 Control+C를 누르세요.'

wait "$metro_pid"
