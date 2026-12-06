import { cp, mkdir, mkdtemp, realpath, symlink, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { join, resolve } from "node:path";

const repo = process.cwd();
const parent = await realpath(await mkdtemp("/tmp/imggen2-electron-restart-"));
const root = join(parent, "app");
await mkdir(root);
await mkdir(join(root, ".offline-preview-data/generated"), { recursive: true });
await writeFile(join(root, ".restart-fixture-owned"), "temporary-offline-test\n", { flag: "wx" });
for (const name of ["lib", "routes", "shared", "bin", "server.js", "config.js", "package.json"]) {
  await cp(resolve(repo, name), join(root, name), { recursive: true });
}
await mkdir(join(root, "ui"));
for (const name of ["node_modules", "resources", "ui/dist", "ui/public"]) await symlink(resolve(repo, name), join(root, name));
const port = Number(process.argv[2] ?? 34617);
if (!Number.isInteger(port) || port === 34334 || port === 47333 || port < 1024) throw new Error("isolated preview port required");
const child = spawn(process.execPath, [join(root, "server.js")], {
  cwd: root, stdio: "inherit", env: { ...process.env, IMGGEN2_CONFIG_DIR: join(root, ".offline-preview-data"), IMGGEN2_OFFLINE_PREVIEW: "1", IMGGEN2_PORT: String(port), IMGGEN2_STRICT_PORT: "1", IMGGEN2_NO_OAUTH_PROXY: "1", IMGGEN2_DISABLE_UPDATE_CHECK: "1" },
});
console.log(JSON.stringify({ fixtureRoot: root, port, pid: child.pid }));
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
child.on("exit", (code) => { process.exitCode = code ?? 0; });
