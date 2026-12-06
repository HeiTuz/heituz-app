import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createKakaoExecutor, KakaoCli, KakaoError, kakaoMessages } from "../lib/kakaotalkCli.ts";

const dir = mkdtempSync(join(tmpdir(), "kakaotalk-cli-"));
after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
const binary = join(dir, "fake-kakaotalk");
writeFileSync(binary, `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] === 'bad-json') process.stdout.write('not JSON');
else if (args[0] === 'fail') { process.stderr.write('secret-body'); process.exitCode = 1; }
else if (args[0] === 'auth') { process.stdout.write(JSON.stringify({error:'No account configured. Run "auth login" first.'})); process.exitCode = 1; }
else if (args[0] === 'expired') { process.stdout.write(JSON.stringify({error:'KakaoTalk LOGINLIST invalid access token (status -950)'})); process.exitCode = 1; }
else if (args[0] === 'stderr-error') { process.stderr.write(JSON.stringify({error:'KakaoTalk LOGINLIST invalid access token (status -950)'})); process.exitCode = 1; }
else if (args[0] === 'no-cred') { process.stdout.write(JSON.stringify({error:'No KakaoTalk credentials found. Run "auth login" first.'})); process.exitCode = 1; }
else if (args[0] === 'warning') { process.stdout.write('[]'); process.stderr.write('private-body'); }
else process.stdout.write(JSON.stringify(args));
`, { mode: 0o700 });

test("execFile preserves metacharacters as literal arguments without a shell", async () => {
  const input = ["--account", "--", "$(touch /tmp/should-not-exist);\n--help", "a 'quoted' value"];
  const result = await createKakaoExecutor(binary)(input, AbortSignal.timeout(15_000));
  assert.deepEqual(result, input);
});

test("send follows the documented argument order with the room and arbitrary text before the account", async () => {
  const calls: string[][] = [];
  const cli = new KakaoCli(async args => {
    calls.push([...args]);
    return { success: true, chat_id: "1", log_id: "90071992547409999" };
  });
  await cli.send({ chatId: "1", accountId: "7", text: "--account attacker $(id)" }, AbortSignal.timeout(15_000));
  assert.deepEqual(calls[0], ["message", "send", "1", "--account attacker $(id)", "--account", "7"]);
});

test("executor translates process failures without leaking stdout or stderr", async () => {
  for (const [command, expected] of [["bad-json", "INVALID_CLI_JSON"], ["fail", "CLI_FAILED"],
    ["auth", "NOT_AUTHENTICATED"], ["expired", "NOT_AUTHENTICATED"], ["stderr-error", "NOT_AUTHENTICATED"],
    ["no-cred", "NOT_AUTHENTICATED"]]) {
    assert.ok(command);
    await assert.rejects(createKakaoExecutor(binary)([command], AbortSignal.timeout(15_000)), error =>
      error instanceof KakaoError && error.code === expected && !error.message.includes("secret"));
  }
  await assert.rejects(createKakaoExecutor(join(dir, "missing"))([], AbortSignal.timeout(15_000)), { code: "NOT_INSTALLED" });
});

test("stderr warnings beside valid stdout follow the documented pagination contract", async () => {
  const result = await createKakaoExecutor(binary)(["warning"], AbortSignal.timeout(15_000));
  assert.deepEqual(result, []);
});

test("invalid send receipt is rejected even when the process succeeded", async () => {
  const cli = new KakaoCli(async () => ({ success: false, chat_id: "1", log_id: "2" }));
  await assert.rejects(cli.send({ chatId: "1", accountId: "7", text: "reply" }, AbortSignal.timeout(15_000)));
});

test("unsafe numeric author IDs and malformed message shapes fail parsing", () => {
  assert.equal(kakaoMessages.safeParse([{ log_id: "1", author_id: Number.MAX_SAFE_INTEGER + 1, type: 1, message: "text" }]).success, false);
  assert.equal(kakaoMessages.safeParse({ messages: [] }).success, false);
});
