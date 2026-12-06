import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { startHarness, type Harness } from "./_multiRunHarness.ts";
import { startNodeApp } from "./_nodeApp.ts";

/**
 * `heituz node generate` against a real engine and a scripted provider. The same command run twice is one
 * request (the provider is called once, the repeat reports the earlier run), an unknown outcome is said so with
 * exit code 9 and does not bill again however often the command is repeated, and only `--new` (and, past an
 * unknown attempt, `--supersede <attempt>`) sends another call.
 */

let h: Harness;
let node: Awaited<ReturnType<typeof startNodeApp>>;
before(async () => { h = await startHarness("cli-node-dedupe"); node = await startNodeApp(h); });
after(async () => { await node.close(); await h.stop(); });
beforeEach(() => { h.reset(); });

interface Ran { code: number | null; stdout: string; stderr: string; json: any }

function cli(...args: string[]): Promise<Ran> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--import", "tsx", "bin/imggen2.ts", ...args, "--server", node.base], {
      cwd: process.cwd(),
      env: { PATH: process.env.PATH ?? "", HOME: h.dir, USERPROFILE: h.dir, TMPDIR: h.dir, NODE_OPTIONS: process.env.NODE_OPTIONS ?? "",
        IMGGEN2_CONFIG_DIR: h.dir, IMGGEN2_GENERATED_DIR: join(h.dir, "cli-generated"), IMGGEN2_LOG_LEVEL: "silent", NO_COLOR: "1" },
    });
    let stdout = "", stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => {
      let parsed: any = null;
      for (const line of stdout.split("\n").reverse()) { try { parsed = JSON.parse(line); break; } catch { /* not the JSON line */ } }
      resolve({ code, stdout, stderr, json: parsed });
    });
  });
}

const generate = (prompt: string, ...flags: string[]) => cli("node", "generate", prompt, "--no-stream", "--json", "--timeout", "30", ...flags);

describe("heituz node generate: the same command is the same request", () => {
  it("runs once; the repeat reports the earlier run and its stored file and the provider is not called again", async () => {
    const first = await generate("cli dedupe one");
    assert.equal(first.code, 0, first.stderr);
    assert.match(first.json.requestId, /^gi-[0-9a-f]{32}$/);
    assert.equal(h.state.renderCalls, 1);
    const again = await generate("cli dedupe one");
    assert.equal(again.code, 0, again.stderr);
    assert.equal(again.json.deduplicated, true);
    assert.equal(again.json.requestId, first.json.requestId);
    assert.equal(again.json.nodeId, first.json.nodeId, "the same stored result");
    assert.ok(readFileSync(again.json.path).length > 0, "and the path points at the stored file");
    assert.equal(dirname(again.json.path), join(h.dir, "generated"), "replayed nodes use the server library, not the CLI folder");
    assert.equal(h.state.renderCalls, 1, "no second billed call");
    const other = await generate("cli dedupe one, different");
    assert.notEqual(other.json.requestId, first.json.requestId);
    assert.equal(h.state.renderCalls, 2);
  });

  it("the streaming mode finds the earlier run too, and --out receives the stored file", async () => {
    const streamed = await cli("node", "generate", "cli dedupe stream", "--timeout", "30");
    assert.equal(streamed.code, 0, streamed.stderr);
    assert.match(streamed.stdout, /✓ node n_/);
    assert.ok(streamed.stdout.includes(join(h.dir, "generated") + "/"), "streamed nodes report their server library path");
    assert.match(streamed.stdout, /request: gi-[0-9a-f]{32}/);
    assert.equal(h.state.renderCalls, 1);
    const out = join(h.dir, "copy.png");
    const again = await cli("node", "generate", "cli dedupe stream", "--out", out, "--timeout", "30");
    assert.equal(again.code, 0, again.stderr);
    assert.match(again.stdout, /already run/);
    assert.ok(readFileSync(out).length > 0);
    assert.equal(h.state.renderCalls, 1);
  });

  it("--new generates again; --supersede without --new is refused before anything is sent", async () => {
    const first = await generate("cli dedupe new");
    const second = await generate("cli dedupe new", "--new");
    assert.equal(second.code, 0, second.stderr);
    assert.notEqual(second.json.requestId, first.json.requestId);
    assert.equal(h.state.renderCalls, 2);
    const bad = await generate("cli dedupe new", "--supersede", "att_x");
    assert.equal(bad.code, 2);
    assert.equal(h.state.renderCalls, 2);
  });

  it("an unknown outcome exits 9 with the guidance, repeating the command never bills again, --new is refused until the attempt is named", async () => {
    h.script("drop");
    const first = await generate("cli dedupe unknown");
    assert.equal(first.code, 9, first.stdout + first.stderr);
    assert.equal(first.json.code, "OUTCOME_UNKNOWN");
    assert.match(first.json.message, /결과 불명 — `heituz run status gi-[0-9a-f]{32}`로 확인, 재실행해도 새로 과금되지 않음/);
    assert.equal(h.state.renderCalls, 1);
    const requestId = first.json.requestId;

    const again = await generate("cli dedupe unknown");
    assert.equal(again.code, 9);
    assert.equal(again.json.requestId, requestId);
    const human = await cli("node", "generate", "cli dedupe unknown", "--no-stream");
    assert.equal(human.code, 9);
    assert.match(human.stderr, /결과 불명/);
    assert.match(human.stderr, /does not bill again/);
    assert.equal(h.state.renderCalls, 1, "three repeats, still one billed call");

    const status = await cli("run", "status", requestId, "--json");
    assert.equal(status.code, 9);
    assert.equal(status.json.outcome, "in-doubt");
    const attemptId = status.json.run.steps[0].attempts[0].attemptId;

    const fresh = await generate("cli dedupe unknown", "--new");
    assert.equal(fresh.code, 9, "a new request beside an attempt in doubt is refused");
    assert.equal(fresh.json.code, "RUN_STEP_UNCERTAIN");
    assert.equal(fresh.json.attemptId, attemptId);
    assert.equal(h.state.renderCalls, 1);

    const accepted = await generate("cli dedupe unknown", "--new", "--supersede", attemptId);
    assert.equal(accepted.code, 0, accepted.stdout + accepted.stderr);
    assert.equal(h.state.renderCalls, 2, "exactly the one accepted call");
  });

  it("the streaming mode reports an unknown outcome the same way (the stream broke after the request was sent)", async () => {
    h.script("drop");
    const first = await cli("node", "generate", "cli dedupe unknown stream", "--timeout", "30");
    assert.equal(first.code, 9, first.stdout + first.stderr);
    assert.match(first.stderr, /결과 불명/);
    assert.equal(h.state.renderCalls, 1);
    const again = await cli("node", "generate", "cli dedupe unknown stream", "--timeout", "30");
    assert.equal(again.code, 9);
    assert.equal(h.state.renderCalls, 1);
  });

  it("a definite failure is reported without sending anything again; --new tries again", async () => {
    h.script("reject");
    const first = await generate("cli dedupe rejected");
    assert.notEqual(first.code, 0);
    assert.equal(h.state.renderCalls, 1);
    const again = await generate("cli dedupe rejected");
    assert.equal(again.code, 1);
    assert.equal(again.json.code, "EARLIER_RUN_FAILED");
    assert.match(again.json.message, /--new/);
    assert.equal(h.state.renderCalls, 1);
    const retry = await generate("cli dedupe rejected", "--new");
    assert.equal(retry.code, 0, retry.stdout + retry.stderr);
    assert.equal(h.state.renderCalls, 2);
  });
});

describe("heituz run status", () => {
  it("shows a stored result with exit 0, and a request that does not exist with exit 5", async () => {
    const made = await generate("cli status ok");
    const ok = await cli("run", "status", made.json.requestId);
    assert.equal(ok.code, 0, ok.stderr);
    assert.match(ok.stdout, /succeeded/);
    const missing = await cli("run", "status", "gi-00000000000000000000000000000000");
    assert.equal(missing.code, 5);
    assert.match(missing.stderr, /no such run/);
  });
});
