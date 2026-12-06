import { join } from "node:path";

export type IsolationOptions = {
  home: string;
  stubUrl: string;
  mode: "minimax" | "oauth-expired" | "minimax-billing";
  withoutMinimaxKey: boolean;
  lan?: { token: string; publicOrigins?: readonly string[] };
};

function stubOrigin(value: string): { origin: string; port: string } {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error("E2E_STUB_URL_INVALID"); }
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.username || url.password
    || !url.port || url.port === "47333" || url.search || url.hash || Number(url.port) <= 0 || Number(url.port) > 65535) {
    throw new Error("E2E_STUB_URL_INVALID");
  }
  return { origin: url.origin, port: url.port };
}

export function makeAppEnv(inherited: NodeJS.ProcessEnv, options: IsolationOptions): NodeJS.ProcessEnv {
  const { home, stubUrl } = options;
  const { origin, port } = stubOrigin(stubUrl);
  const env: NodeJS.ProcessEnv = {};
  for (const key of ["PATH", "SystemRoot", "WINDIR", "COMSPEC", "PATHEXT", "TMPDIR", "TMP", "TEMP"]) {
    if (inherited[key] !== undefined) env[key] = inherited[key];
  }
  const tmp = join(home, "tmp");
  Object.assign(env, {
    IMGGEN2_CONFIG_DIR: home, IMGGEN2_DB_PATH: join(home, "sessions.db"),
    IMGGEN2_GENERATED_DIR: join(home, "generated"), IMGGEN2_TRASH_DIR: join(home, "generated/.trash"),
    IMGGEN2_PORT: "0", IMGGEN2_HOST: "127.0.0.1", IMGGEN2_NO_OAUTH_PROXY: "1",
    // The server's npm update check would open a TLS connection to the registry; fixtures stay offline.
    IMGGEN2_DISABLE_UPDATE_CHECK: "1",
    IMGGEN2_OAUTH_PROXY_PORT: port,
    IMGGEN2_MINIMAX_REGION: "global_en",
    IMGGEN2_MINIMAX_GLOBAL_BASE_URL: stubUrl, IMGGEN2_MINIMAX_CN_BASE_URL: stubUrl,
    IMGGEN2_NAI_BASE_URL: origin,
    IMGGEN2_NAI_ACCOUNT_BASE_URL: origin,
    DOTENV_CONFIG_PATH: join(home, "fixture.env"), IMGGEN2_E2E_HOME: home,
    IMGGEN2_TEST_HOME: home, IMGGEN2_TEST_EXEC_PATH: join(home, "runtime/bin/node"),
    IMGGEN2_TEST_ARGV1: join(home, "runtime/bin/imggen2"), TSX_DISABLE_CACHE: "1",
    IMGGEN2_E2E_ALLOWED_ORIGIN: origin, TMPDIR: tmp, TMP: tmp, TEMP: tmp,
  });
  if (!options.withoutMinimaxKey) env.MINIMAX_API_KEY = "e2e-minimax-key";
  if (options.lan) {
    env.IMGGEN2_HOST = "0.0.0.0";
    env.IMGGEN2_LAN_TOKEN = options.lan.token;
    env.IMGGEN2_PUBLIC_ORIGINS = JSON.stringify(options.lan.publicOrigins ?? []);
    env.IMGGEN2_E2E_LAN_BIND = "1";
  }
  return env;
}
