# HeiTuz 저장소 규칙

에이전트(Claude Code, Codex 등)가 이 저장소에서 작업할 때의 규칙이다. `CLAUDE.md`와 같은 내용이다.

## 정본

- 사용법과 구조 요약: `README.md`.

## 언어

- 대화, 문서, 커밋 메시지는 한국어로 쓴다. 코드, 식별자, 명령어, 로그 인용은 영어 그대로 둔다.

## 안전 기본값

- 모든 npm 명령과 테스트는 `scripts/isolated.sh <명령>`으로 돌린다(임시 HOME, 빈 환경). 예: `scripts/isolated.sh npm test`.
- 실제 생성, 로그인, 키 입력, 유료·구독 사용량이 드는 호출, 외부 네트워크 호출은 기본 금지다. 사용자가 요청한 범위에서만 한다.
- 이 앱이 아닌 다른 앱의 설치본, 서버, 데이터 폴더, 로그인 정보를 읽거나 쓰지 않는다. 서버와 Electron은 테스트가 띄우는 격리 fixture 외에는 띄우지 않는다.
- push는 명시 승인 후에만 한다. 커밋은 단계별로 로컬에 만든다.

## 이름 규칙

- 제품 이름은 HeiTuz다. 화면·문서·설치본(`/Applications/HeiTuz.app`, `com.heituz.desktop`)·CLI(`heituz`)·MCP 서버(`heituz`, 도구 `heituz_*`)가 이 이름을 쓴다. 아래 내부 식별자(`IMGGEN2_*`, `x-imggen2-*`, `imggen2.` 이름공간, 저장 형식 id, `/api/health`의 `app: "imggen2"`)는 제품 이름과 별개인 고정 키라 HeiTuz로 바꾸지 않는다.
- 환경변수 `IMGGEN2_*`, 헤더 `x-imggen2-*`, 계약·스키마 이름공간 `imggen2.`. 옛 접두어를 읽는 호환 alias를 만들지 않는다.
- 서버 식별은 `/api/health`의 `app: "imggen2"`다. attach, stop, takeover 판단은 이 표지가 있을 때만 한다.
- 기본 포트 47333, 설정·DB는 `lib/appPaths.ts`의 `defaultConfigDir()`, 이미지 라이브러리는 `defaultLibraryDir()`. 자동 이주 코드는 넣지 않는다.
- 업데이트: 자사 원격 채널이 생기기 전까지 `desktop/lib/updater.mjs`의 `UPDATE_CHANNEL`은 `null`이다. 설치본은 로컬 피드 폴더(`IMGGEN2_UPDATE_FEED_DIR`, 기본 `~/HeiTuz-releases/feed`, 개발판은 `~/HeiTuz-releases/feed-development`, `scripts/release/build-local.sh`가 채움)에 `latest-mac.yml`이 있을 때만 그 폴더를 loopback으로 내주며 업데이트하고, 없으면 IPC는 "disabled"로 답한다.
- 설치본 교체: 이 Mac의 `/Applications/HeiTuz.app`은 개발판이고 `scripts/release/build-local.sh --distribution development --install /Applications --yes`로만 바꾼다. 제품 판은 `--distribution`을 생략한 기본값이다. 교체 전 앱이나 교체된 앱을 `.app` 번들로 복사해 두지 않는다(결과 폴더 포함). Launchpad와 Spotlight가 사본마다 앱으로 띄운다. 되돌릴 판은 피드의 zip(제품 판은 `~/HeiTuz-releases/feed`, 개발판은 `~/HeiTuz-releases/feed-development`)이나, 피드에 없는 판이면 스크립트가 남기는 `~/HeiTuz-releases/backups.noindex`의 zip을 쓴다.

## `skill/` 경계

- `skill/`은 별도 공개 저장소로 나가는 subtree다. 이 저장소의 다른 작업에서 수정하지 않는다.
- 고쳐야 하면 skill만 담은 커밋으로 하고, 커밋 메시지는 공개돼도 되는 내용으로 쓴다. 공개 push는 릴리스이므로 매번 승인을 받는다.

## 검증

```sh
scripts/isolated.sh npm run typecheck
scripts/isolated.sh npm run typecheck:tests
scripts/isolated.sh npm run lint
scripts/isolated.sh npm run ui:build
scripts/isolated.sh npm test
```

- 새 체크아웃이나 워크트리에는 빌드 산출물(`server.js`, `bin/imggen2.js`, `ui/dist`)이 없다. `npm test`는 시작 전에 이를 확인하고 없으면 빌드 명령을 알려 주며 멈춘다. 먼저 `scripts/isolated.sh npm run build:server`, `scripts/isolated.sh npm run build:cli`, `scripts/isolated.sh npm run ui:build`를 실행한다.
- 전체 테스트는 실패가 0이어야 한다(남겨 둔 기준선 실패는 없다).
- 이름 변경으로 기대값만 달라진 테스트는 고친다. 단언을 약화하거나 skip하지 않는다.
- 화면 변경은 실제 렌더링으로 확인한다.

## 코딩 규칙

- ES Module만 쓴다. 파일은 500줄 미만, 함수는 50줄 미만을 유지한다.
- async 코드의 try/catch는 오류를 변환·기록·표면화하는 경계에서만 쓴다. 다시 던지기만 하는 catch는 쓰지 않는다.
- 설정값은 `config.ts`나 환경변수에 둔다. 하드코딩하지 않는다.
- `shared/`는 서버·렌더러가 함께 쓰는 계약 패키지(워크플로 스키마, 포트, ModelCapability, 그래프 저장 한도)다. `node:`·Electron·DOM을 import하지 않고 `lib/`·`routes/`를 거꾸로 import하지도 않는다(`tests/shared-boundary.test.ts`가 검사). 렌더러는 zod가 번들에 들어가지 않도록 `shared/index.ts` 대신 하위 모듈을 import한다.

## 정식 릴리스 버전

직전 정식 태그를 기준으로 다음 버전 `MAJOR.MINOR.PATCH`를 정한다. 여러 종류의 변경을 함께 배포하면 가장 큰 변경을 기준으로 한 자리만 올리고, 그 오른쪽 자리는 모두 0으로 맞춘다.

| 이번 릴리스의 변경 | 올릴 자리 | 직전 버전이 `3.26.5`일 때 |
| --- | --- | --- |
| 기존 CLI 호출, API 또는 저장된 워크플로 등의 호환성이 깨짐 | 앞자리(MAJOR) | `4.0.0` |
| 호환성을 유지하면서 기능 추가 | 가운데 자리(MINOR) | `3.27.0` |
| 호환성을 유지하면서 버그만 수정 | 마지막 자리(PATCH) | `3.26.6` |

각 자리는 독립된 정수이므로 10 이상도 쓸 수 있다. 정한 버전을 루트 `package.json`과 `package-lock.json`의 루트 패키지 버전에 반영하고 `v<버전>`으로 태그한다.

## 브랜치와 커밋

- 커밋 메시지는 한국어이고, 끝에 빈 줄을 두고 `Co-Authored-By` 줄을 붙인다.
- 다른 에이전트가 만든 미커밋 변경은 되돌리거나 stash하지 않는다.
