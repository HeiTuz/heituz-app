/**
 * 2026-10-16 incident: a CLI test pointed at a stand-in server through IMGGEN2_ADVERTISE_FILE, the stand-in was
 * slow to answer its health probe, and findRunningServer fell through to localhost:47333, the installed app. The
 * test then logged the user's real Grok session out. Two layers stop that: IMGGEN2_NO_DEFAULT_SERVER=1 removes the
 * default-port candidate, and the isolated-run preload refuses any connection to that port.
 */
import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { findRunningServer } from "../bin/lib/client.ts";
import { isolationEnv } from "./_isolatedEnv.ts";

const realFetch = globalThis.fetch;
const saved = { server: process.env.IMGGEN2_SERVER, adv: process.env.IMGGEN2_ADVERTISE_FILE, none: process.env.IMGGEN2_NO_DEFAULT_SERVER };
afterEach(() => {
  globalThis.fetch = realFetch;
  for (const [key, value] of [["IMGGEN2_SERVER", saved.server], ["IMGGEN2_ADVERTISE_FILE", saved.adv], ["IMGGEN2_NO_DEFAULT_SERVER", saved.none]] as const) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});

/** Runs discovery against an advertised server that never answers; returns the origins it tried. */
async function discoveryAttempts(noDefault: boolean): Promise<{ attempts: string[]; found: unknown }> {
  const root = await mkdtemp(join(tmpdir(), "imggen2-no-default-"));
  try {
    const advertise = join(root, "advertise.json");
    await writeFile(advertise, JSON.stringify({ url: "http://127.0.0.1:9" }));
    delete process.env.IMGGEN2_SERVER;
    process.env.IMGGEN2_ADVERTISE_FILE = advertise;
    if (noDefault) process.env.IMGGEN2_NO_DEFAULT_SERVER = "1"; else delete process.env.IMGGEN2_NO_DEFAULT_SERVER;
    const attempts: string[] = [];
    // Nothing leaves the process: every request is recorded and refused, as a slow or dead stand-in would be.
    globalThis.fetch = (async (input: unknown) => {
      attempts.push(new URL(String(input)).origin);
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    const found = await findRunningServer({ includeEnv: false });
    return { attempts, found };
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

describe("CLI server discovery in tests", () => {
  it("falls back to the default port without the guard (what hit the installed app)", async () => {
    const { attempts } = await discoveryAttempts(false);
    assert.ok(attempts.some((origin) => origin.endsWith(":47333")), `expected a default-port attempt, saw ${attempts.join(",")}`);
  });

  it("never tries the default port when IMGGEN2_NO_DEFAULT_SERVER=1 and the advertised server is dead", async () => {
    const { attempts, found } = await discoveryAttempts(true);
    assert.deepEqual(attempts, ["http://127.0.0.1:9"]);
    assert.equal(found, null);
  });

  it("isolation env for spawned CLIs carries the guard", () => {
    assert.equal(isolationEnv().IMGGEN2_NO_DEFAULT_SERVER, "1");
  });
});

describe("isolated-run preload", () => {
  it("refuses a connection to the installed app port even on loopback", async () => {
    const preload = join(process.cwd(), "scripts", "no-external-network.mjs");
    const script = `import net from "node:net";
      const socket = net.connect({ host: "127.0.0.1", port: 47333 });
      socket.on("error", (error) => { console.log(error.message); process.exit(0); });
      socket.on("connect", () => { console.log("CONNECTED"); process.exit(1); });`;
    const output = await new Promise<string>((resolve) => {
      const child = spawn(process.execPath, ["--import", preload, "--input-type=module", "-e", script], { env: { PATH: process.env.PATH ?? "" } });
      let text = "";
      const timer = setTimeout(() => child.kill("SIGKILL"), 10_000);
      child.stdout.on("data", (chunk) => { text += chunk; });
      child.on("close", () => { clearTimeout(timer); resolve(text); });
    });
    assert.match(output, /installed app port 47333 blocked/);
  });
});
