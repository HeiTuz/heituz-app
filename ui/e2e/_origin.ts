// studio e2e 가 붙는 오프라인 미리보기 서버의 출처. 포트는 scripts/run-studio-e2e.sh 가 IMGGEN2_E2E_PORT 로 넘긴다
// (--port auto 면 빈 포트, 아무것도 안 주면 34334). spec 과 하네스는 "http://127.0.0.1:34334" 를 직접 쓰지 말고 이 파일을 쓴다.
// 같은 값이 ui/playwright.studio.config.ts 의 baseURL 이다.
const DEFAULT_PORT = 34334;

function resolvePort(raw: string | undefined): number {
  if (raw === undefined || raw === "") return DEFAULT_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error(`IMGGEN2_E2E_PORT must be an integer from 1024 to 65535, got "${raw}"`);
  return port;
}

export const E2E_PORT = resolvePort(process.env.IMGGEN2_E2E_PORT);
export const E2E_ORIGIN = `http://127.0.0.1:${E2E_PORT}`;
