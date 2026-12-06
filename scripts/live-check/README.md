# 실호출 검증 매트릭스 실행기 (2026-10-14)

행렬(`matrix-20261014.json`)을 계획 7.1 단계 또는 묶음(P0·A·B·C·D) 순서대로 보내는 실행기다. 진입점은 `run-live-calls.mjs --matrix`다. 옛 한 단계짜리 사용법(`--step chatgpt-1` 등)은 이 문서와 따로 쓴다.

**실제 호출은 사용자가 승인한 범위에서만 실행한다.** 로그인은 사람이 직접 한다. 시험(`tests/live-check-matrix-*.test.ts`)은 루프백의 가짜 앱 서버만 쓴다.

## 승인과 최대 값

2026-10-14 사용자 승인 기준이다. 승인 문구는 글자 그대로 넣어야 한다.

| 묶음 | 승인 문구 | 최대 값 |
| --- | --- | --- |
| P0·A·B (현행 main 이미지) | `내 계정 사용량 비용 승인` | `--max-images 94` (세 묶음이 한 합계를 나눠 쓴다) |
| C (Grok 영상) | `내 계정 영상 사용량 비용 승인` | `--max-videos 19` |
| D (`lane/image-upgrades` 병합 뒤 이미지) | `내 계정 사용량 비용 승인` | `--max-images 18` (D는 자기 합계를 따로 센다) |
| E (API 키 레인) | 미승인 | 실행기가 거절한다 |

장수는 상류로 POST를 보낸 줄이 결과와 상관없이 요청 장수만큼 센다(문서 7.2). 앱이 거절한 줄만 0이다. 다음 줄을 더하면 최대 값을 넘는 경우 그 줄은 보내지 않고 멈춘다.

## 준비

1. 드라이런은 요청을 하나도 보내지 않는다. 저장소 규칙대로 `scripts/isolated.sh`로 돌린다.
   ```bash
   scripts/isolated.sh node scripts/live-check/run-live-calls.mjs --matrix scripts/live-check/matrix-20261014.json --group A
   ```
2. 고정 입력(색 타일, 용량 타일, 편집 원본, 마스크, 긴 프롬프트)을 만든다. 비용 0이고 `output/` 아래에만 쓴다.
   ```bash
   scripts/isolated.sh node scripts/live-check/makeFixtures.mjs
   ```
3. 설치본·Dev 프로필과 분리한 개발 서버에서 ChatGPT·Grok 계정을 연결한다. 실제 전송은 격리 HOME이 아니라 사람의 셸에서 한다(앱 서버가 로그인 상태를 갖고 있다). `--server`는 루프백 주소(`127.0.0.1`, `localhost`, `[::1]`)만 받는다.
4. 영상(C)은 `ffprobe`가 PATH에 있어야 한다. 없으면 실행기가 C 묶음을 전송 전에 건너뛴다(`skipped-no-ffprobe`).

## 실행 순서와 서버 준비

2026-10-15 사용자 승인에서는 설치본과 Dev 프로필을 사용하지 않는다. 별도 개발 서버에서 사람이 직접 로그인하고, 실제 전송은 승인 범위에서만 실행기로 한다. 인증 파일을 다른 프로필에서 복사하지 않는다.

일반 단계는 개발 서버의 `IMGGEN2_LIVE_CHECK=1`, 탐색 단계는 `IMGGEN2_LIVE_PROBE=1`을 사용한다. 실행기는 health의 `liveCheck: true`, native OAuth, 각 레인의 로그인 상태를 확인한다. 이 모드에서는 이미지/영상 POST의 인증 재전송과 자동 토큰 갱신, 영상 모델 fallback을 하지 않는다. 패키징은 활성화 모듈을 제외하므로 설치본에서 환경변수만으로 탐색을 켤 수 없다.

`--stage`는 계획 7.1의 교차 순서를 지킨다. `--group`과 동시에 쓰지 않는다. 아래 명령은 각각 끝난 영수증과 중단 사유를 확인한 뒤 다음 단계로 진행한다. 셸 반복문으로 연속 실행하지 않는다.

```bash
RUN="node scripts/live-check/run-live-calls.mjs --matrix scripts/live-check/matrix-20261014.json --yes --server $S"
IMG="내 계정 사용량 비용 승인"

$RUN --stage preflight --approval "$IMG" --max-images 94 --max-videos 19
$RUN --stage ratios --approval "$IMG" --max-images 94
$RUN --stage 2k --approval "$IMG" --max-images 94
$RUN --stage options --approval "$IMG" --max-images 94
$RUN --stage limits --approval "$IMG" --max-images 94

# 탐색 서버로 전환. 요구 환경값:
# IMGGEN2_OAUTH_GENERATION_TIMEOUT_MS=900000
# IMGGEN2_MAX_REF_COUNT=16 IMGGEN2_OAUTH_MAX_EDIT_IMAGES=16
# IMGGEN2_MAX_REF_B64_BYTES=25165824
$RUN --stage 4k --approval "$IMG" --max-images 94
```

A17 결과가 생기면 `four-k-review`로 멈춘다. A16/A17 전후의 Codex 사용량 창 차이와 실제 응답 usage를 영수증에 남긴다. 퍼센트는 서버의 정수 반올림 값이고 창이 초기화됐으면 차이는 미확인이다. **사람이 차감 폭을 확인하고 계속 승인한 뒤에만** `--after-4k "4k 사용량 확인 후 계속 승인"`을 같은 4k 명령에 붙인다. 승인 전에는 다른 stage로 바꾸거나 재시작해도 요청을 보내지 않는다.

```bash
# 4k 계속 승인과 해당 단계 완료 뒤
$RUN --stage probe --approval "$IMG" --max-images 94
$RUN --stage video --approval "내 계정 영상 사용량 비용 승인" --max-videos 19
$RUN --stage merged --approval "$IMG" --max-images 18
```

영상 한도는 P0 영상 가드 유출과 C의 합계다. D 이미지 18장은 별도다. E는 승인 밖이다. `--out`이나 행렬을 바꿔 영수증을 우회하지 않는다. 원장은 전체 행렬 SHA에 묶여 있으며 stage 선택으로 분리되지 않는다.

서버 meta에는 실제 응답의 echo·usage, 참조 파트 수, 플래너 프롬프트 수, 부분 프레임 인덱스, 상류 HTTP 상태/실패 단계를 기록한다. 상류가 주지 않은 값은 추정하지 않는다. echo가 없으면 `accepted-only`이며 적용 통과가 아니다. D11은 render 응답 헤더를 관측한 뒤 취소 DELETE를 한 번 보내고 저장 결과를 확인한다. 취소 전에 완료되면 `cancel-window-missed`, 취소 결과가 unknown이면 즉시 중단하며 재전송하지 않는다.

## 멈췄을 때

멈추면 종료 코드 2이고 이유와 다음 행동이 한국어로 출력된다(`matrixRun.mjs`의 `STOP_MESSAGES`). 자주 만나는 것만 적는다.

- `unknown`(네트워크 오류, 5xx, 추적 시간 초과): 같은 줄을 자동으로 다시 보내지 않는다. 앱 기록과 사용량을 확인한 뒤 둘 중 하나를 고른다.
  ```bash
  $RUN --group A --approval "$IMG" --max-images 94 --supersede <attemptId>   # 사람이 다시 보내기로 정함
  $RUN --group A --approval "$IMG" --max-images 94 --abandon <attemptId>     # 결과를 버리고 계속(요청 장수는 셈에 남음)
  ```
  `<attemptId>`는 화면 요약에 나오지 않는다. `ledger.jsonl`에서 해당 줄(`"phase":"result"`, 멈춘 `rowId`)의 `attemptId`를 읽는다. 서버가 attemptId를 주지 않아 `null`이면 `--supersede`는 쓸 수 없고(`LIVE_CHECK_ATTEMPT_ID_UNKNOWN`), 같은 줄의 `requestId`를 `--abandon`에만 쓸 수 있다.
- `auth`(401·403), `rate-limit`(429): 재로그인이나 대기 뒤 다시 실행하면 그 줄은 건너뛰고 이어 간다. Grok 403이면 본문의 `[WKE=...]` 원문을 ledger에서 확인한다.
- `k-drift`: 레인 배율이 3% 넘게 움직였다. `verdicts.jsonl`의 calibration을 보고 받아들이면 `--accept-k gpt`(또는 `grok`)를 붙여 다시 실행한다. 받아들이기 전에는 다시 시작해도 계속 멈춘다.
- `guard-leak`: P0 가드 줄이 막지 못했다. 가드를 고치기 전에는 이어 가지 않는다.
- `config-restore-failed`: 설정을 직접 원래 값으로 되돌린 뒤 다시 실행한다. 바꾼 설정은 항상 ledger에 먼저 적히고, 다음 시작 때 다른 무엇보다 먼저 복원한다.
- `max-images`, `max-videos`: 승인한 최대 값에 닿았다. 값을 올리려면 새 승인이 필요하다.

## 결과 파일

모두 `output/live-check/matrix-20261014/` 아래이고 커밋하지 않는다.

- `ledger.jsonl`: 줄마다 intent(보내기 전), result(영수증), skip, config before·restored
- `verdicts.jsonl`: 자동 판정(픽셀, 시그니처, 알파, 색 빈, 비율 오차, 등급, `k`)
- `results/`: 받아 둔 결과 파일
- `review.html`: 사람이 볼 확인 페이지. 참고 기록이고 게이트에는 쓰지 않는다
- 끝난 뒤 결과 정리는 새 문서로 사람이 한다
