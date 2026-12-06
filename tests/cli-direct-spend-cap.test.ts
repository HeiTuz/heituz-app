import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { checkDirectSpendCap } from "../bin/lib/workflowSpend.ts";
import { laneBilling } from "../lib/laneBilling.ts";

/** A stand-in server that lists a ready subscription lane and a ready credit lane and counts every call that would send something. */
let server: Server, base = "";
const sent: string[] = [], bodies: string[] = [];
const lane = (id: string) => ({ status: "ready", defaults: { image: id }, models: { image: [{ id }], video: [] } });
before(async () => {
  server = createServer((req, res) => {
    if (req.method === "POST") { sent.push(req.url ?? ""); let body = ""; req.on("data", (chunk) => (body += chunk)); req.on("end", () => bodies.push(body)); }
    // No earlier run to reuse, so the call goes on to send.
    if (req.method === "GET" && req.url?.startsWith("/api/runs/")) res.statusCode = 404;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(req.url === "/api/models" ? { lanes: { oauth: lane("gpt-6-luna"), fal: lane("fal-test-model") } } : { ok: true }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => { server.close(); });

function cli(...args: string[]): Promise<{ code: number | null; json: Record<string, unknown> | null }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--import", "tsx", "bin/imggen2.ts", ...args, "--json", "--server", base], {
      cwd: process.cwd(), env: { PATH: process.env.PATH ?? "", HOME: "/nonexistent", NODE_OPTIONS: process.env.NODE_OPTIONS ?? "", NO_COLOR: "1", IMGGEN2_LOG_LEVEL: "silent" },
    });
    let stdout = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.on("close", (code) => {
      const line = stdout.split("\n").reverse().find((entry) => entry.startsWith("{"));
      resolve({ code, json: line ? JSON.parse(line) as Record<string, unknown> : null });
    });
  });
}

describe("a credit lane needs a spend cap on a direct generate or edit", () => {
  it("knows which lanes bill credits", () => {
    assert.equal(laneBilling("fal"), "credits");
    assert.equal(laneBilling("oauth"), "subscription");
    assert.equal(laneBilling("nope"), null);
  });

  it("checks the cap like a workflow run does and asks for none on a subscription lane", () => {
    assert.equal(checkDirectSpendCap("credits", 2, undefined).ok, false);
    assert.equal((checkDirectSpendCap("credits", 2, undefined) as { code: string }).code, "CREDIT_SPEND_CAP_REQUIRED");
    assert.deepEqual(checkDirectSpendCap("credits", 2, "5"), { ok: true, spendCap: 5 });
    assert.equal((checkDirectSpendCap("credits", 4, "0") as { code: string }).code, "SPEND_CAP_BELOW_PLAN");
    assert.equal((checkDirectSpendCap("credits", 4, "3") as { code: string }).code, "SPEND_CAP_BELOW_PLAN");
    assert.deepEqual(checkDirectSpendCap("credits", 4, "4"), { ok: true, spendCap: 4 });
    assert.deepEqual(checkDirectSpendCap("subscription", 4, "0"), { ok: true, spendCap: 0 });
    assert.equal((checkDirectSpendCap("credits", 2, "-1") as { code: string }).code, "SPEND_CAP_INVALID");
    assert.deepEqual(checkDirectSpendCap("subscription", 2, undefined), { ok: true, spendCap: null });
    assert.deepEqual(checkDirectSpendCap(null, 1, undefined), { ok: true, spendCap: null });
  });

  it("gen refuses the credit lane without --spend-cap before anything is sent, and exits 5", async () => {
    const refused = await cli("gen", "a fox", "--provider", "fal", "--model", "fal-test-model");
    assert.equal(refused.code, 5);
    assert.equal(refused.json?.code, "CREDIT_SPEND_CAP_REQUIRED");
    assert.deepEqual(sent, []);
  });

  // The cap is the CLI's consent gate only; it is not carried in the direct generation request body.
  it("gen with --spend-cap sends the request and keeps the cap out of the body", async () => {
    const before = sent.length;
    await cli("gen", "a fox", "--provider", "fal", "--model", "fal-test-model", "--spend-cap", "1");
    assert.ok(sent.length > before, "the request was sent");
    assert.ok(bodies.slice(before).every((body) => !body.includes("spendCap")), "no cap in any sent body");
  });

  it("edit refuses the credit lane without --spend-cap, and a subscription lane is not asked for one", async () => {
    const refused = await cli("edit", "/nonexistent.png", "--prompt", "x", "--provider", "fal");
    assert.equal(refused.code, 5);
    assert.equal(refused.json?.code, "CREDIT_SPEND_CAP_REQUIRED");
    const subscription = await cli("gen", "a fox", "--provider", "oauth", "--model", "gpt-6-luna");
    assert.notEqual(subscription.json?.code, "CREDIT_SPEND_CAP_REQUIRED");
  });
});
