import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import sharp from "sharp";
import { startHarness, type Harness } from "./_multiRunHarness.ts";
import { startClassicApp } from "./_classicApp.ts";

/**
 * `heituz gen`, `edit` and `multimode` against a real engine and a scripted provider. Like `node generate`: the same command
 * run twice is one request (the provider is called once, the repeat reports the earlier run), an unknown outcome is said
 * so with exit code 9 and does not bill again however often the command is repeated, and only `--new` (and, past an
 * attempt in doubt, `--supersede <attempt>`) sends another call.
 */

let h: Harness;
let app: Awaited<ReturnType<typeof startClassicApp>>;
before(async () => { h = await startHarness("cli-classic-dedupe"); app = await startClassicApp(h); });
after(async () => { await app.close(); await h.stop(); });
beforeEach(() => { h.reset(); });

interface Ran { code: number | null; stdout: string; stderr: string; json: any }

function cli(...args: string[]): Promise<Ran> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--import", "tsx", "bin/imggen2.ts", ...args, "--server", app.base], {
      cwd: process.cwd(),
      env: { PATH: process.env.PATH ?? "", HOME: h.dir, USERPROFILE: h.dir, TMPDIR: h.dir, NODE_OPTIONS: process.env.NODE_OPTIONS ?? "",
        IMGGEN2_CONFIG_DIR: h.dir, IMGGEN2_GENERATED_DIR: join(h.dir, "generated"), IMGGEN2_LOG_LEVEL: "silent", NO_COLOR: "1" },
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

const target = ["--provider", "oauth", "--model", "gpt-6-luna"];
const gen = (prompt: string, ...flags: string[]) => cli("gen", prompt, ...target, "--json", "--timeout", "30", ...flags);

describe("heituz gen: the same command is the same request", () => {
  it("runs once; the repeat reports the earlier run and its stored file and the provider is not called again", async () => {
    const out = join(h.dir, "first.png");
    const first = await gen("cli classic one", "-o", out);
    assert.equal(first.code, 0, first.stdout + first.stderr);
    assert.equal(h.state.renderCalls, 1);
    const again = await gen("cli classic one", "-o", join(h.dir, "second.png"));
    assert.equal(again.code, 0, again.stdout + again.stderr);
    assert.equal(again.json.deduplicated, true);
    assert.equal(again.json.images.length, 1);
    assert.ok(readFileSync(join(h.dir, "second.png")).length > 0, "the stored file was copied to --out");
    assert.equal(h.state.renderCalls, 1, "no second billed call");
    const other = await gen("cli classic one, different", "-o", join(h.dir, "third.png"));
    assert.equal(other.code, 0);
    assert.equal(h.state.renderCalls, 2);
    const count = await gen("cli classic one", "-n", "2", "-d", join(h.dir, "dir"));
    assert.equal(count.code, 0, count.stdout + count.stderr);
    assert.equal(h.state.renderCalls, 4, "a different count is a different request");
  });

  it("--new generates again; --supersede without --new is refused before anything is sent", async () => {
    await gen("cli classic new", "-o", join(h.dir, "a.png"));
    const second = await gen("cli classic new", "--new", "-o", join(h.dir, "b.png"));
    assert.equal(second.code, 0, second.stdout + second.stderr);
    assert.equal(h.state.renderCalls, 2);
    const bad = await gen("cli classic new", "--supersede", "att_x");
    assert.equal(bad.code, 2);
    assert.equal(h.state.renderCalls, 2);
  });

  it("an unknown outcome exits 9 with the guidance, a repeat never bills again, --new is refused until the attempts are named", async () => {
    h.script("drop");
    const first = await gen("cli classic unknown");
    assert.equal(first.code, 9, first.stdout + first.stderr);
    assert.equal(first.json.code, "OUTCOME_UNKNOWN");
    assert.match(first.json.message, /결과 불명 — `heituz run status gc-[0-9a-f]{32}`로 확인, 재실행해도 새로 과금되지 않음/);
    assert.equal(h.state.renderCalls, 1);
    const requestId = first.json.requestId;
    const again = await gen("cli classic unknown");
    assert.equal(again.code, 9);
    assert.equal(again.json.requestId, requestId);
    const human = await cli("gen", "cli classic unknown", ...target);
    assert.equal(human.code, 9);
    assert.match(human.stderr, /결과 불명/);
    assert.equal(h.state.renderCalls, 1, "three repeats, still one billed call");

    const status = await cli("run", "status", requestId, "--json");
    assert.equal(status.code, 9);
    const attemptId = status.json.run.steps[0].attempts[0].attemptId;

    const fresh = await gen("cli classic unknown", "--new");
    assert.equal(fresh.code, 9, "a new request beside an attempt in doubt is refused");
    assert.equal(fresh.json.code, "RUN_STEP_UNCERTAIN");
    assert.deepEqual(fresh.json.attemptIds, [attemptId]);
    assert.equal(h.state.renderCalls, 1);

    const accepted = await gen("cli classic unknown", "--new", "--supersede", attemptId, "-o", join(h.dir, "anew.png"));
    assert.equal(accepted.code, 0, accepted.stdout + accepted.stderr);
    assert.equal(h.state.renderCalls, 2, "exactly the one accepted call");
    h.script("drop");
    const lostAnew = await gen("cli classic unknown two", "--new");
    assert.equal(lostAnew.code, 9);
    assert.doesNotMatch(lostAnew.json.message, /재실행해도 새로 과금되지 않음/, "a --new command is a new request each time: it must not promise that");
    assert.match(lostAnew.json.message, /--new/);
  });

  it("a definite failure is reported as such on repeat, and --new tries again", async () => {
    h.script("reject");
    const first = await gen("cli classic refused");
    assert.notEqual(first.code, 0);
    assert.notEqual(first.code, 9, "a refusal is not in doubt");
    const again = await gen("cli classic refused");
    assert.equal(again.json.code, "EARLIER_RUN_FAILED");
    assert.equal(h.state.renderCalls, 1);
    const retry = await gen("cli classic refused", "--new", "-o", join(h.dir, "retry.png"));
    assert.equal(retry.code, 0, retry.stdout + retry.stderr);
    assert.equal(h.state.renderCalls, 2);
  });
});

describe("a batch of which only some images arrived", () => {
  it("the repeat hands over the stored images, says the rest failed, and sends nothing", async () => {
    h.script("success", "reject");
    const dir = join(h.dir, "partial");
    const first = await gen("cli classic partial", "-n", "2", "-d", dir);
    assert.notEqual(first.code, 9, "a refusal is not in doubt");
    const calls = h.state.renderCalls;
    assert.equal(calls, 2);
    const again = await gen("cli classic partial", "-n", "2", "-d", join(h.dir, "partial-again"));
    assert.equal(again.code, 1, again.stdout + again.stderr);
    assert.equal(again.json.code, "PARTIAL_RESULT");
    assert.equal(again.json.images.length, 1, "the image that arrived is handed over");
    assert.ok(readFileSync(again.json.images[0].path).length > 0);
    assert.match(again.json.message, /1 image\(s\) were received and stored; the rest failed/);
    assert.equal(h.state.renderCalls, calls);
  });
});

describe("heituz edit and multimode share the contract", () => {
  it("edit: the repeat reports the earlier run; an unknown outcome exits 9 and is not billed again", async () => {
    const source = join(h.dir, "source.png");
    writeFileSync(source, await sharp({ create: { width: 8, height: 8, channels: 3, background: "#336699" } }).png().toBuffer());
    const edit = (...flags: string[]) => cli("edit", source, "--prompt", "cli classic edit", ...target, "--json", "--timeout", "30", ...flags);
    const first = await edit("-o", join(h.dir, "edit1.png"));
    assert.equal(first.code, 0, first.stdout + first.stderr);
    assert.equal(h.state.renderCalls, 1);
    const again = await edit("-o", join(h.dir, "edit2.png"));
    assert.equal(again.code, 0, again.stdout + again.stderr);
    assert.equal(again.json.deduplicated, true);
    assert.equal(h.state.renderCalls, 1);
    h.script("drop");
    const lostCmd = (...flags: string[]) => cli("edit", source, "--prompt", "cli classic edit lost", ...target, "--json", "--timeout", "30", ...flags);
    const lost = await lostCmd();
    assert.equal(lost.code, 9, lost.stdout + lost.stderr);
    const repeat = await lostCmd();
    assert.equal(repeat.code, 9);
    assert.equal(h.state.renderCalls, 2, "the lost edit was sent once");
  });

  it("multimode: the repeat reports the earlier run (every image) and sends nothing", async () => {
    const dir = join(h.dir, "mm");
    const first = await cli("multimode", "cli classic stages", ...target, "-n", "2", "-d", dir, "--json", "--timeout", "30");
    assert.equal(first.code, 0, first.stdout + first.stderr);
    const calls = h.state.renderCalls;
    assert.ok(calls >= 1);
    const again = await cli("multimode", "cli classic stages", ...target, "-n", "2", "-d", join(h.dir, "mm2"), "--json", "--timeout", "30");
    assert.equal(again.code, 0, again.stdout + again.stderr);
    assert.equal(again.json.deduplicated, true);
    assert.equal(h.state.renderCalls, calls);
  });
});
