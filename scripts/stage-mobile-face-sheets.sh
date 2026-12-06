#!/usr/bin/env bash
# 시험 앱의 '내 얼굴 확인'에 보여 줄 기록 시트를 시뮬레이터에 넣는다.
# 시트는 저장소의 시험 사진 juri-frontal.png 정면 한 장으로 예전에 실제 생성한 결과다(얼굴 등록 설계 11절 E0·E0b·E0d).
# 생성·네트워크 호출은 하지 않고 파일만 복사한다.
set -euo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd)"
device="${HEITUZ_PREVIEW_SIMULATOR:-3D2588F8-FA64-405A-83E0-E523D7EEADBB}"
bundle=com.heituz.engineharness
source_dir="${1:-$HOME/exports/imggen2-mobile-spec-probe-20261125}"
subject=juri-frontal.png
sheets=(
  "none enroll-e0/sheet-J-plain.png"
  "bare enroll-e0d/sheet-J-bare2.png"
  "r1 enroll-e0b/sheet-J-R1.png"
  "r2 enroll-e0b/sheet-J-R2.png"
)

caches="$(xcrun simctl get_app_container "$device" "$bundle" data)/Library/Caches"
digest() { shasum -a 256 "$1" | cut -d' ' -f1; }
if [[ "$(digest "$caches/preview-samples/$subject")" != "$(digest "$repo/references/retouch-reference/originals/$subject")" ]]; then
  printf '%s\n' '시뮬레이터의 시험 사진이 기록 시트를 만든 사진과 달라 시트를 넣지 않았습니다.' >&2
  exit 1
fi

target="$caches/preview-sheets"
mkdir -p "$target"
entries=()
for sheet in "${sheets[@]}"; do
  strength="${sheet%% *}"
  file="$source_dir/${sheet#* }"
  if [[ ! -f "$file" ]]; then
    printf '%s\n' "기록 시트가 없습니다: $file" >&2
    exit 1
  fi
  cp "$file" "$target/$strength.png"
  entries+=("{\"strength\": \"$strength\", \"name\": \"$strength.png\", \"subject\": \"$subject\"}")
done
(IFS=,; printf '[%s]\n' "${entries[*]}") > "$target/list.json"
printf '%s\n' "기록 시트 ${#entries[@]}장을 넣었습니다: $target"
