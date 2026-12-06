import { execFile } from "node:child_process";
import { homedir, tmpdir } from "node:os";

type Probe = (cli: string, args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;
const probe: Probe = (cli, args) => new Promise(resolve => {
  execFile(cli, args, { timeout: 10000, env: { HOME: homedir(), PATH: "/usr/bin:/bin:/usr/sbin:/sbin", TMPDIR: tmpdir() } },
    (error, stdout, stderr) => resolve({ code: error ? 1 : 0, stdout, stderr }));
});

/** Read-only option/auth compatibility check. Does not disable SDK-internal retries. */
export async function assertNativeCliReady(cli: string, run: Probe = probe) {
  const result = await run(cli, ["--config", 'model_provider="openai"', "--config", 'forced_login_method="chatgpt"',
    "login", "status"]);
  if (result.code !== 0 || !result.stdout.concat(result.stderr).includes("Logged in using ChatGPT")) {
    throw Object.assign(new Error("Official native ChatGPT readiness could not be confirmed; no model invocation performed."),
    { code: "OFFICIAL_CLI_NOT_READY" });
  }
  return { compatible: true, appAutomaticResubmission: false, sdkRetriesDisabled: false,
    sdkRetryControl: "not_exposed_for_builtin_openai" } as const;
}
