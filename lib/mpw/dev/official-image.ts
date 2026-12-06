import { join } from "node:path";
import { homedir, tmpdir } from "node:os";
import { readRegularFile } from "./regular-file.js";
import { runEnhancementProcess, type EnhancementProcess } from "./local-codex.js";

/** One helper invocation, official CLI only; no credentials or HTTP client in this adapter. */
export function officialImageTransport(host: {
  cli: string; skillScripts: string; wrapper: string; python: string; dataRoot: string; requestId: string;
}, run: EnhancementProcess = runEnhancementProcess) {
  return async (init: RequestInit): Promise<Response> => {
    const body = typeof init.body === "string" ? JSON.parse(init.body) : null;
    if (!body || body.n !== 1 || typeof body.prompt !== "string") throw new Error("Single text-only image required");
    const output = join(host.dataRoot, `${host.requestId}.source.png`), receipt = join(host.dataRoot, `${host.requestId}.image-receipt.json`);
    await run({ executable: host.python, args: [host.wrapper, host.skillScripts, host.cli, output, receipt],
      cwd: host.dataRoot, stdin: JSON.stringify({ prompt: body.prompt }), shell: false, timeoutMs: 950000,
      ...(init.signal ? { signal: init.signal } : {}),
      env: { HOME: homedir(), PATH: "/usr/bin:/bin:/usr/sbin:/sbin", TMPDIR: tmpdir(), LANG: "en_US.UTF-8" } });
    const evidence = JSON.parse((await readRegularFile(receipt, 131072)).toString("utf8"));
    if (evidence.transport_state !== "succeeded" || evidence.transport !== "official-codex-cli-subscription") throw new Error("Official image receipt unavailable");
    const image = await readRegularFile(output, 52428800);
    return new Response(JSON.stringify({ data: [{ b64_json: image.toString("base64") }], executionEvidence: evidence }),
      { headers: { "Content-Type": "application/json" } });
  };
}
