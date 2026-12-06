# HeiTuz (Claude Code 진입)

저장소 규칙의 전체 내용은 `AGENTS.md`에 있고, 이 파일은 같은 요지다. 둘이 어긋나면 `AGENTS.md`를 따른다.

- **언어**: 대화, 문서, 커밋은 한국어. 코드와 식별자는 영어.
- **격리 실행**: npm 명령과 테스트는 항상 `scripts/isolated.sh <명령>`으로 돌린다(임시 HOME, `env -i`).
- **실생성·로그인 금지(기본)**: 실제 생성, 로그인, 키 입력, 과금되는 호출, 외부 네트워크 호출은 사용자가 요청한 범위에서만 한다. 다른 앱의 설치본·서버·데이터 폴더는 건드리지 않는다.
- **`skill/` 경계**: 별도 공개 subtree다. 다른 작업에서 수정하지 않고, 고칠 때는 skill만 담은 커밋으로 한다.
- **이름 규칙**: 제품 이름은 HeiTuz다(화면·문서·설치본·CLI `heituz`·MCP `heituz`). 아래 내부 식별자는 제품 이름과 별개인 고정 키라 HeiTuz로 바꾸지 않는다. `IMGGEN2_*` 환경변수, `x-imggen2-*` 헤더, `imggen2.` 이름공간. 옛 이름 호환 alias 금지. 서버 식별은 `/api/health`의 `app: "imggen2"`.
- **검증**: `typecheck`, `typecheck:tests`, `lint`, `ui:build`, `npm test`. 기준선은 실패 0이고, 그대로 유지해야 한다.
- **설치본 교체**: 이 Mac의 설치본은 개발판이라 `scripts/release/build-local.sh --distribution development --install /Applications --yes`로만 한다(제품 판은 `--distribution` 생략이 기본값, 개발판 피드는 `~/HeiTuz-releases/feed-development`). 교체 전·후 앱을 `.app`으로 복사해 두지 않는다(Launchpad 중복). 되돌릴 zip은 제품 판이면 `~/HeiTuz-releases/feed`, 개발판이면 `~/HeiTuz-releases/feed-development`에 있고, 피드에 없는 판은 `~/HeiTuz-releases/backups.noindex`의 zip.
- 정식 릴리스 번호는 [AGENTS.md의 정식 릴리스 버전](AGENTS.md#정식-릴리스-버전)에 따라 정한다.
- **git**: push는 승인 후에만, 커밋은 단계별 로컬 커밋, 메시지는 한국어.
