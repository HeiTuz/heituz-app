import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { executionChildEnv } from "./_executionTestProcess.ts";
import { inheritedHome, isolationEnv, networkBlockNodeOptions } from "./_isolatedEnv.ts";

const PRELOAD = fileURLToPath(new URL("../scripts/no-external-network.mjs", import.meta.url));

/** What scripts/isolated.sh hands a test run. */
function isolatedParent(home: string): NodeJS.ProcessEnv {
  return { PATH: process.env.PATH, HOME: home, TMPDIR: home, LANG: "C", NODE_OPTIONS: `--import=${PRELOAD}` };
}

test("only HOME and the network-block preload cross from the parent; ambient loader flags and credentials do not", () => {
  const parent = {
    PATH: "/bin", HOME: "/isolated/home", OPENAI_API_KEY: "sk-secret", IMGGEN2_CONFIG_DIR: "/real/config",
    NODE_OPTIONS: `--require /ambient/loader.js --import=${PRELOAD} --max-old-space-size=64`,
  };
  const child = executionChildEnv(parent);
  assert.equal(child.HOME, "/isolated/home");
  assert.equal(child.NODE_OPTIONS, `--import=${PRELOAD}`);
  assert.equal(child.PATH, "/bin");
  assert.equal(child.OPENAI_API_KEY, undefined);
  assert.equal(child.IMGGEN2_CONFIG_DIR, undefined);
  assert.equal(networkBlockNodeOptions({ NODE_OPTIONS: `--import ${PRELOAD}` }), `--import=${PRELOAD}`, "the two-token spelling is accepted");
  assert.equal(networkBlockNodeOptions({ NODE_OPTIONS: "--import tsx" }), undefined);
  assert.equal(networkBlockNodeOptions({}), undefined);
});

test("a parent without HOME still gives the child a HOME that is not the real one", () => {
  const home = inheritedHome({ PATH: "/bin" });
  assert.notEqual(home, userInfo().homedir);
  assert.equal(executionChildEnv({ PATH: "/bin" }).HOME, home);
  assert.deepEqual(isolationEnv({ PATH: "/bin", HOME: "/h" }), { IMGGEN2_NO_DEFAULT_SERVER: "1", HOME: "/h" });
});

test("a child process built by executionChildEnv sees the isolated HOME and cannot reach an external host", () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "imggen2-child-isolation-")));
  try {
    const script = `
      import os from "node:os";
      import net from "node:net";
      const socket = net.connect({ host: "203.0.113.1", port: 80 });
      socket.once("connect", () => { console.log(JSON.stringify({ home: os.homedir(), connected: true })); process.exit(0); });
      socket.once("error", (error) => { console.log(JSON.stringify({ home: os.homedir(), connected: false, code: error.code, message: error.message })); process.exit(0); });
    `;
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      env: executionChildEnv(isolatedParent(home)), encoding: "utf8", timeout: 20_000,
    });
    assert.equal(run.status, 0, run.stderr);
    const seen = JSON.parse(run.stdout) as { home: string; connected: boolean; code?: string; message?: string };
    assert.equal(seen.home, home, "os.homedir() is the isolated HOME");
    assert.notEqual(seen.home, userInfo().homedir);
    assert.equal(seen.connected, false);
    assert.equal(seen.code, "ECONNREFUSED");
    assert.match(seen.message ?? "", /external network blocked in isolated run: 203\.0\.113\.1/);
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("this run is itself isolated: the HOME its children inherit is not the real home", () => {
  assert.notEqual(executionChildEnv().HOME, userInfo().homedir, "run tests through scripts/isolated.sh");
  assert.ok(networkBlockNodeOptions(), "the network-block preload must be active: run tests through scripts/isolated.sh");
});

test("the network block judges a controlled resolver by the address it returns, and still refuses real names", () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "imggen2-preload-lookup-")));
  try {
    const script = `
      import net from "node:net";
      import dns from "node:dns";
      const server = net.createServer((socket) => { socket.on("error", () => {}); socket.end("ok"); }).listen(0, "127.0.0.1", async () => {
        const port = server.address().port;
        const attempt = (options) => new Promise((resolve) => {
          const socket = net.connect({ port, ...options });
          socket.once("connect", () => { socket.destroy(); resolve("connected"); });
          socket.once("error", (error) => resolve(error.code + " " + error.message));
        });
        const pinned = (address) => (host, options, callback) => options.all ? callback(null, [{ address, family: 4 }]) : callback(null, address, 4);
        const results = {
          customLoopback: await attempt({ host: "pinned.fixture.invalid", lookup: pinned("127.0.0.1") }),
          customExternal: await attempt({ host: "pinned.fixture.invalid", lookup: pinned("203.0.113.1") }),
          realName: await attempt({ host: "pinned.fixture.invalid" }),
        };
        const realLookup = dns.lookup;
        dns.lookup = pinned("127.0.0.1");
        results.replacedResolver = await attempt({ host: "pinned.fixture.invalid" });
        dns.lookup = realLookup;
        console.log(JSON.stringify(results));
        server.close();
      });
    `;
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      env: executionChildEnv(isolatedParent(home)), encoding: "utf8", timeout: 20_000,
    });
    assert.equal(run.status, 0, run.stderr);
    const results = JSON.parse(run.stdout) as Record<string, string>;
    assert.equal(results.customLoopback, "connected");
    assert.equal(results.replacedResolver, "connected");
    assert.match(results.customExternal!, /^ECONNREFUSED external network blocked in isolated run: 203\.0\.113\.1 \(resolved from pinned\.fixture\.invalid\)/);
    assert.match(results.realName!, /^ECONNREFUSED external network blocked in isolated run: pinned\.fixture\.invalid$/);
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
