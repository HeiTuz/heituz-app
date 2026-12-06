import { spawn } from "node:child_process";
import { homedir, tmpdir } from "node:os";

/** Official CLI status only. Discard identity fields; never inspect credential files. */
export function claudeAccountReady(executable: string): Promise<boolean> {
  return new Promise(resolve => {
    let output = "", finished = false;
    const child = spawn(executable, ["auth", "status", "--json"], {
      shell: false, cwd: tmpdir(), stdio: ["ignore", "pipe", "ignore"],
      env: { HOME: homedir(), PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LANG: "en_US.UTF-8" },
    });
    const finish = (ready: boolean) => { if (finished) return; finished = true; clearTimeout(timer); output = ""; resolve(ready); };
    const timer = setTimeout(() => { child.kill("SIGTERM"); finish(false); }, 5000);
    child.stdout.on("data", (data: Buffer) => {
      if (output.length + data.length > 16384) { child.kill("SIGTERM"); finish(false); }
      else if (!finished) output += data.toString("utf8");
    });
    child.once("error", () => finish(false));
    child.once("close", code => {
      if (finished) return;
      try {
        const view = JSON.parse(output) as { loggedIn?: boolean; authMethod?: string };
        finish(code === 0 && view.loggedIn === true && view.authMethod === "claude.ai");
      } catch { finish(false); }
    });
  });
}
