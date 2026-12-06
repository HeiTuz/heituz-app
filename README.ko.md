# HeiTuz

[English](README.md) · 한국어

이미지 제작 데스크톱 앱이다. Electron 셸(`desktop/`)이 로컬 Express 서버(`server.ts`)를 띄우고, 서버가 React/Vite UI(`ui/`)와 SQLite 저장소를 제공한다. MIT 라이선스 오픈소스 이미지 스튜디오를 포크해 독립 제품으로 개발 중이다. 출처, 기준 커밋, 라이선스 원문은 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)에 있다. 라이선스는 [LICENSE](LICENSE)를 따른다.


## 실행

Node 22 이상이 필요하다. 모든 명령은 격리 래퍼로 돌린다(아래 "격리 실행").

```sh
scripts/isolated.sh npm ci
scripts/isolated.sh npm run ui:install
scripts/isolated.sh npm run ui:build
scripts/isolated.sh npm start            # 서버 + 웹 UI, 기본 포트 47333
```

데스크톱 앱(개발 실행):

```sh
cd desktop && npm ci && npm run prepare:app && npm start
```

CLI 이름은 `heituz`다(`bin/imggen2.ts`, 빌드 후 `bin/imggen2.js`).

## 에이전트(Codex·Claude Code·Grok CLI)에서 쓰기

에이전트에는 `heituz mcp`를 stdio MCP 서버로 등록한다. `<path>`는 현재 설치본의 CLI를 실행하는 절대 경로다. Linux 헤드리스 박스에서는 고정 래퍼 (예: `~/bin/heituz`)가 해당 설치의 Node와 `bin/imggen2.js`를 `exec`하게 한다. Grok Bot 커넥터도 이 래퍼를 command로, `["mcp"]`를 args로 사용한다. 래퍼는 인자와 종료 코드를 그대로 전달하고 stdout에는 MCP 메시지만 출력해야 한다.

```sh
claude mcp add heituz -s user -- <path> mcp
codex mcp add heituz -- <path> mcp
grok mcp add heituz -s user -- <path> mcp
```

앱의 에이전트 연결 API는 설치된 Grok CLI를 같은 검색 경로에서 찾아 공식 add/remove/list 명령으로 등록·해제·조회한다. Grok 설정 파일을 직접 쓰지 않는다. 등록 command는 HeiTuz 설정 폴더의 `bin/heituz`다(macOS 기본 `~/Library/Application Support/HeiTuz/bin/heituz`, Linux 기본 `~/.heituz/bin/heituz`). 이 소유자 전용 래퍼는 현재 설치본의 번들 CLI와 Electron 실행 환경을 유지하므로 같은 위치에 앱을 업데이트해도 등록 경로가 유지된다. 앱을 옮겼다면 다시 연결해 래퍼를 갱신한다. 연결 시 지정된 `IMGGEN2_CONFIG_DIR`, `IMGGEN2_SERVER`, `IMGGEN2_LAN_TOKEN`만 래퍼에 보존하며, 토큰이 들어갈 수 있어 파일 권한은 700이다. `grok mcp list`로 등록을 조회하고 `grok mcp remove heituz -s user`로 해제한다. `heituz doctor --json`은 Grok 미설치 여부와 로컬 등록 경로를 함께 진단한다.

소스 설치에서 래퍼 없이 등록한다면 `<path>` 자리에 `/absolute/path/to/node /absolute/path/to/heituz-desktop/bin/imggen2.js`를 넣는다. macOS Electron 실행 파일을 쓰는 경우에는 `ELECTRON_RUN_AS_NODE=1`도 MCP 실행 환경에 지정해야 한다. Codex는 등록 후 `~/.codex/config.toml`(또는 `$CODEX_HOME/config.toml`)의 기존 섹션에 다음 값을 둔다.

```toml
[mcp_servers.heituz]
tool_timeout_sec = 600
```

기존 command와 args는 유지한다. 원격 서버에 붙는 Linux 래퍼는 `IMGGEN2_SERVER`와 필요한 `IMGGEN2_LAN_TOKEN`을 프로세스 환경에서 전달한다. 예를 들어 `grok mcp add heituz -s user -- ~/bin/heituz mcp`로 등록한다. 경로·서버 URL은 실행 머신 기준이고 서버 저장 파일 경로와 에이전트 로컬 파일 경로는 다를 수 있다. 서버 파일을 직접 읽거나 URL을 받을 수 없는 Bot은 MCP 원본 결과 전달의 base64 모드를 사용해 MIME·파일명과 함께 수신한 바이트를 로컬 파일로 복원한다. 축소 JPEG preview는 원본 PNG·알파·전체 해상도를 대신하지 않는다.

첫 작업은 `heituz status --json`, `heituz models --json`, `heituz defaults --json`으로 로그인·지원 모델·기본값을 확인하는 것이다. 비대화형 에이전트의 `setup`은 exit 2로 거절된다. 로그인은 사용자가 `heituz login`(헤드리스는 `--device`) 또는 `heituz grok login`으로 하고, UI 설정은 `heituz open`으로 연다.

다음은 프롬프트를 이미지 노드에 연결한 `workflow.json`이다. 논리 정본은 `imggen2.workflow/1`이며 좌표는 `ui`에 둔다. 사용 가능한 타입·포트·파라미터는 `heituz graph catalog --json`으로 조회한다.

```json
{
  "schema": "imggen2.workflow/1",
  "nodes": [
    {
      "id": "prompt", "type": "text.input", "typeVersion": 1,
      "params": { "prompt": "흰 배경 위의 파란 도자기 컵 제품 사진" },
      "ui": { "x": 0, "y": 0 }
    },
    {
      "id": "image", "type": "image.generate", "typeVersion": 1,
      "params": { "n": 1 },
      "ui": { "x": 360, "y": 0 }
    }
  ],
  "edges": [
    { "from": { "node": "prompt", "port": "text" },
      "to": { "node": "image", "port": "prompt" }, "index": 0 }
  ],
  "exposed": []
}
```

```sh
heituz graph validate workflow.json --json
heituz graph save workflow.json --title "컵 제품 사진" --json
# save가 반환한 sessionId를 사용한다.
heituz graph plan --session <sessionId> --json
# plan의 sessionId, graphVersion, targets(쉼표로 연결), requestId, planHash를 그대로 전달한다.
heituz workflow run --session <sessionId> --graph-version <graphVersion> \
  --target <targets> --request-id <requestId> --plan-hash <planHash> --json
heituz workflow status <requestId> --json
```

`validate`는 오프라인이며 `save`와 `plan`은 실행 중인 앱 서버가 필요하다. `plan`은 dry run이므로 생성하지 않는다. `workflow run`은 실제 생성을 시작하므로 사용자의 실행 승인을 받은 뒤 호출한다. 크레딧 단계는 계획에 맞는 `--spend-cap <n>`도 필요하다. Grok 영상은 `workflow video`로 단계별 실행하며 fal 영상은 그래프 구성·저장까지만 지원한다.

라이브러리 조회는 `assets list|folders|tags`, 프리셋 조회는 `presets list`를 사용한다. 각 명령의 `--help`로 옵션을 확인하고, 옵션처럼 생긴 프롬프트는 `heituz gen -- --version`처럼 `--` 뒤에 둔다.

## 검증

```sh
scripts/isolated.sh npm run typecheck
scripts/isolated.sh npm run typecheck:tests
scripts/isolated.sh npm run lint
scripts/isolated.sh npm test             # node:test 전체
scripts/isolated.sh npm run ui:build
```

전체 테스트는 실패 0이 기준이다.

### 격리 실행

`scripts/isolated.sh`는 임시 HOME과 빈 환경(`env -i`)으로 명령을 돌린다. 개발 머신의 로그인, API 키, 다른 앱의 데이터 폴더와 `IMGGEN2_*` 덮어쓰기 값이 테스트로 새지 않게 하려는 장치다. 테스트와 npm 명령은 항상 이걸로 감싼다.

## 구조

| 경로 | 내용 |
| --- | --- |
| `server.ts`, `config.ts`, `routes/`, `lib/` | 로컬 Express 서버, 설정, API 라우트, 도메인 로직 |
| `bin/` | CLI(`heituz`) |
| `ui/` | React/Vite UI(Zustand) |
| `desktop/` | Electron 셸, electron-builder 설정 |
| `tests/` | node:test 계약·회귀 테스트(`ui/e2e`는 Playwright) |
| `skill/` | 에이전트용 HeiTuz 스킬. 별도 공개 subtree라 이 저장소 작업에서 건드리지 않는다 |

## 데이터 위치와 포트

- 설정·DB: macOS는 `~/Library/Application Support/HeiTuz`, 그 밖의 OS는 `~/.heituz`. 이미지 라이브러리는 `~/Documents/HeiTuz/Library`.
- 서버 기본 포트는 47333이다. `/api/health`가 `app: "imggen2"`로 자신을 밝히고, 데스크톱과 CLI는 이 표지가 없는 서버에는 붙지 않는다.
- 환경변수는 `IMGGEN2_*`, 요청 헤더는 `x-imggen2-*`만 읽는다. 옛 이름은 읽지 않는다.
- 자동 업데이트는 꺼져 있다. 자사 배포 채널이 생기기 전까지 확인·다운로드 호출이 일어나지 않는다.

## 비용 경계

기본 개발 흐름은 비용이 들지 않는다. 테스트는 fixture와 가짜 provider만 쓴다. 실제 생성(구독 사용량, KIE 크레딧, API 과금), 로그인, 외부 네트워크 호출은 사용자가 요청했을 때만 하고, 요청마다 범위와 상한을 먼저 밝힌다.
