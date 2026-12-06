import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

/**
 * scripts/isolated.sh runs a command with a throwaway HOME. It exec's the command, so the command keeps the wrapper's pid,
 * exit status, signals, stdin and process group; the HOME is removed once the command (and whatever inherited it) has ended.
 */

const wrapper = join(import.meta.dirname, "..", "scripts", "isolated.sh");
const parents: string[] = [];
after(() => { for (const dir of parents) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });

interface Ended { code: number | null; signal: NodeJS.Signals | null; stdout: string }

/** Runs the wrapper; `onFirstLine` sees the child's first stdout line (its HOME) while it still runs. */
function run(args: string[], options: { input?: string; onFirstLine?: (pid: number, line: string) => void; detached?: boolean; env?: NodeJS.ProcessEnv } = {}): Promise<Ended> {
  return new Promise((resolve, reject) => {
    const parent = mkdtempSync(join(tmpdir(), "iso-wrap-"));
    parents.push(parent);
    const child = spawn("bash", [wrapper, ...args], { env: { ...process.env, ...options.env, TMPDIR: parent },
      stdio: ["pipe", "pipe", "inherit"], detached: options.detached ?? false });
    let stdout = "";
    let announced = false;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
      if (!announced && stdout.includes("\n")) { announced = true; options.onFirstLine?.(child.pid!, stdout.split("\n")[0]!); }
    });
    child.on("error", reject);
    // "close" waits for stdout to end, which the cleanup reader holds until it has removed the HOME.
    child.on("close", (code, signal) => resolve({ code, signal, stdout }));
    child.stdin.end(options.input ?? "");
  });
}

const firstLine = (stdout: string) => stdout.split("\n")[0]!;

describe("scripts/isolated.sh", () => {
  it("passes the child's exit status on and removes the throwaway HOME", async () => {
    const ended = await run(["bash", "-c", 'echo "$HOME"; exit 7']);
    assert.equal(ended.code, 7);
    const home = firstLine(ended.stdout);
    assert.match(home, /imggen2-home-/);
    assert.equal(existsSync(home), false);
  });

  it("keeps arguments, stdin and the network preload, with no inherited variables", async () => {
    process.env.IMGGEN2_WRAPPER_LEAK = "leak";
    try {
      const ended = await run(["bash", "-c", 'echo "$HOME"; read line; printf "[%s]" "$@" "$line" "${IMGGEN2_WRAPPER_LEAK:-none}"; echo; echo "$NODE_OPTIONS"', "_", "a b", "", 'c"d'],
        { input: "from stdin\n" });
      assert.equal(ended.code, 0);
      const [, values, nodeOptions] = ended.stdout.split("\n");
      assert.equal(values, '[a b][][c"d][from stdin][none]');
      assert.match(nodeOptions!, /no-external-network\.mjs/);
    } finally {
      delete process.env.IMGGEN2_WRAPPER_LEAK;
    }
  });

  it("a TERM sent to the wrapper's pid ends the command by that signal, and the HOME is removed", async () => {
    const ended = await run(["bash", "-c", 'echo "$HOME"; exec sleep 30'], { onFirstLine: (pid) => process.kill(pid, "SIGTERM") });
    assert.equal(ended.signal, "SIGTERM");
    assert.equal(existsSync(firstLine(ended.stdout)), false);
  });

  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    it(`a ${signal} to the whole process group (Ctrl-C, timeout, a closed terminal) ends the command by it, and the HOME is removed`, async () => {
      const ended = await run(["bash", "-c", 'echo "$HOME"; exec sleep 30'], { detached: true, onFirstLine: (pid) => process.kill(-pid, signal) });
      assert.equal(ended.signal, signal);
      assert.equal(existsSync(firstLine(ended.stdout)), false);
    });
  }

  describe("IMGGEN2_ISOLATED_GUI", () => {
    const show = ["bash", "-c", 'echo "$HOME"; for n in DISPLAY WAYLAND_DISPLAY XDG_RUNTIME_DIR XAUTHORITY IMGGEN2_ISOLATED_GUI; do if [ -n "${!n+x}" ]; then printf "%s=%s;" "$n" "${!n}"; fi; done; echo'];
    const display = { DISPLAY: ":5", WAYLAND_DISPLAY: "wayland-1", XDG_RUNTIME_DIR: "/tmp/xdg-runtime-box-5", XAUTHORITY: "/home/box/.Xauthority" };

    it("passes nothing of the display by default", async () => {
      const ended = await run(show, { env: display });
      assert.equal(ended.code, 0);
      assert.equal(ended.stdout.split("\n")[1], "");
    });

    it("passes the display variables that are set, and only them, when asked", async () => {
      const ended = await run(show, { env: { ...display, IMGGEN2_ISOLATED_GUI: "1" } });
      assert.equal(ended.code, 0);
      const [home, values] = ended.stdout.split("\n");
      assert.equal(values, "DISPLAY=:5;WAYLAND_DISPLAY=wayland-1;XDG_RUNTIME_DIR=/tmp/xdg-runtime-box-5;XAUTHORITY=/home/box/.Xauthority;");
      assert.match(home!, /imggen2-home-/, "the HOME is still the throwaway one");
      const partial = await run(show, { env: { DISPLAY: ":1", WAYLAND_DISPLAY: "", XDG_RUNTIME_DIR: undefined, XAUTHORITY: undefined, IMGGEN2_ISOLATED_GUI: "1" } });
      assert.equal(partial.stdout.split("\n")[1], "DISPLAY=:1;", "an empty or missing variable is not created");
      const other = await run(show, { env: { ...display, IMGGEN2_ISOLATED_GUI: "yes" } });
      assert.equal(other.stdout.split("\n")[1], "", "only the value 1 opts in");
    });
  });
});
