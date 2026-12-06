import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";

/**
 * scripts/release/clean-build-output.mjs empties a release worktree of compiled output before it is built again, so the
 * .js of a source that no longer exists cannot ship. The fixture uses this repository's own .gitignore: what counts as
 * build output is whatever that file ignores under the paths desktop/electron-builder.yml packages.
 */

const repo = join(import.meta.dirname, "..");
const script = join(repo, "scripts", "release", "clean-build-output.mjs");
const roots: string[] = [];
after(() => { for (const dir of roots) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });

function worktree(files: string[], tracked: string[] = []): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "clean-build-")));
  roots.push(root);
  execFileSync("git", ["init", "-q", root]);
  copyFileSync(join(repo, ".gitignore"), join(root, ".gitignore"));
  for (const file of [...files, ...tracked]) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), "x\n");
  }
  if (tracked.length > 0) execFileSync("git", ["-C", root, "add", "-f", "--", ...tracked]);
  return root;
}
// Runs from a throwaway repository of its own: if the script ever fell back to the current directory, it would clean
// that one and not the checkout the tests run in.
let bystander = "";
const BYSTANDER_FILE = "lib/bystander.js";
function run(...args: string[]) {
  if (!bystander) bystander = worktree([BYSTANDER_FILE]);
  return spawnSync(process.execPath, [script, ...args], { cwd: bystander, encoding: "utf8" });
}
const present = (root: string, files: string[]) => files.filter((file) => existsSync(join(root, file)));

describe("release worktree build output", () => {
  const stale = ["server.js", "config.js", "lib/gone.js", "lib/deep/er/gone.js", "routes/gone.js", "shared/a/gone.js",
    "bin/imggen2.js", "bin/commands/gone.js", "bin/commands/sub/gone.js", "bin/lib/gone.js"];
  // Ignored files that are not compiled output stay, also inside the packaged paths.
  const kept = ["node_modules/pkg/index.js", "ui/dist/assets/app.js", "desktop/lib/tray.mjs", "desktop/main.mjs",
    "lib/notes.txt", "scripts/tool.mjs", "presets/style.json", "lib/.env", "lib/.local-data/db.sqlite",
    "lib/cache/thumb.bin", "lib/generated/data.json", "routes/output/report.txt", "lib/deep/node_modules/pkg/package.json"];
  // lib/kept-by-git.js matches an ignore pattern and is tracked all the same: Git ignores nothing it tracks.
  const tracked = ["server.ts", "lib/live.ts", "routes/live.ts", "bin/imggen2.ts", "lib/kept-by-git.js"];

  it("removes every compiled file left under the packaged paths and nothing else", () => {
    const root = worktree([...stale, ...kept], tracked);
    const done = run(root);
    assert.equal(done.status, 0, done.stderr);
    assert.deepEqual(present(root, stale), []);
    assert.deepEqual(present(root, kept), kept);
    assert.deepEqual(present(root, tracked), tracked);
    assert.equal(execFileSync("git", ["-C", root, "status", "--porcelain", "--untracked-files=no"], { encoding: "utf8" }), "A  bin/imggen2.ts\nA  lib/kept-by-git.js\nA  lib/live.ts\nA  routes/live.ts\nA  server.ts\n");
  });

  it("covers each compiled path the app package ships", () => {
    // Every packaged pattern that names compiled output must be emptied; a new one in electron-builder.yml fails here until
    // the script (and .gitignore) know about it.
    const builder = readFileSync(join(repo, "desktop", "electron-builder.yml"), "utf8");
    const packaged = [...builder.matchAll(/^ {2}- "?((?:server|config)\.js|(?:bin|lib|routes|shared)\/\*\*\/\*\.js)"?$/gm)].map((match) => match[1]!);
    assert.deepEqual(packaged.sort(), ["bin/**/*.js", "config.js", "lib/**/*.js", "routes/**/*.js", "server.js", "shared/**/*.js"]);
    const otherJs = [...builder.matchAll(/^ {2}- "?([^!"\s][^"\s]*\.js)"?$/gm)].map((match) => match[1]!).filter((entry) => !packaged.includes(entry));
    assert.deepEqual(otherJs, [], "a packaged .js pattern the cleaner does not know");
    // What tsc writes for the sources this repository has: each of those files must be one Git ignores, or the cleaner
    // (which removes ignored files only) would leave it behind after its source is deleted.
    const sources = execFileSync("git", ["-C", repo, "ls-files", "--", "server.ts", "config.ts", "lib", "routes", "shared", "bin"], { encoding: "utf8" })
      .split("\n").filter((file) => file.endsWith(".ts") && !file.endsWith(".d.ts") && !file.endsWith(".test.ts"));
    assert.ok(sources.length > 100);
    const outputs = sources.map((file) => `${file.slice(0, -3)}.js`);
    const ignored = new Set(execFileSync("git", ["-C", repo, "check-ignore", "--no-index", "--stdin"], { encoding: "utf8", input: outputs.join("\n") }).split("\n"));
    assert.deepEqual(outputs.filter((file) => !ignored.has(file)), []);
    const samples = ["server.js", "config.js", outputs.find((file) => file.startsWith("lib/"))!, outputs.find((file) => file.startsWith("routes/"))!,
      outputs.find((file) => file.startsWith("shared/"))!, outputs.find((file) => file.startsWith("bin/commands/"))!, outputs.find((file) => file.startsWith("bin/lib/"))!];
    const root = worktree(samples);
    assert.equal(run(root).status, 0);
    assert.deepEqual(present(root, samples), []);
  });

  it("refuses anything that is not the top of a git worktree, and leaves it untouched", () => {
    const root = worktree(["lib/gone.js"]);
    const plain = realpathSync(mkdtempSync(join(tmpdir(), "clean-build-plain-")));
    roots.push(plain);
    mkdirSync(join(plain, "lib"));
    writeFileSync(join(plain, "lib", "gone.js"), "x\n");
    for (const args of [[], [""], [root, root], [join(root, "lib")], [plain], [join(root, "missing")]]) {
      const done = run(...args);
      assert.notEqual(done.status, 0, JSON.stringify(args));
    }
    assert.ok(existsSync(join(root, "lib", "gone.js")));
    assert.ok(existsSync(join(plain, "lib", "gone.js")));
    assert.ok(existsSync(join(bystander, BYSTANDER_FILE)), "the directory the script was started in is never the target");
  });

  it("ignores a Git environment inherited from the caller", () => {
    // A hook exports GIT_DIR; with it, git -C would read the bystander's repository and not the one named.
    const root = worktree(["lib/gone.js"]);
    if (!bystander) bystander = worktree([BYSTANDER_FILE]);
    const done = spawnSync(process.execPath, [script, root], { cwd: bystander, encoding: "utf8",
      env: { ...process.env, GIT_DIR: join(bystander, ".git"), GIT_WORK_TREE: bystander, GIT_INDEX_FILE: join(bystander, ".git", "index") } });
    assert.equal(done.status, 0, done.stderr);
    assert.ok(!existsSync(join(root, "lib", "gone.js")));
    assert.ok(existsSync(join(bystander, BYSTANDER_FILE)));
  });

  it("is a Node script that runs git without a shell, and the shell version is gone", () => {
    const source = readFileSync(script, "utf8");
    assert.match(source, /execFileSync\("git"/);
    assert.doesNotMatch(source, /shell:\s*true|\bexecSync\b|\bspawnSync\b/);
    assert.ok(!existsSync(join(repo, "scripts", "release", "clean-build-output.sh")));
  });

  it("handles spaces and newlines in paths and removes a symbolic link without following it", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "clean build ")));
    roots.push(root);
    execFileSync("git", ["init", "-q", root]);
    copyFileSync(join(repo, ".gitignore"), join(root, ".gitignore"));
    const odd = ["lib/a b/x y.js", "lib/new\nline.js"];
    for (const file of odd) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), "x\n");
    }
    // An ignored directory whose name looks like output stays with what it holds; only files are removed.
    mkdirSync(join(root, "lib", "keepdir.js"), { recursive: true });
    writeFileSync(join(root, "lib", "keepdir.js", "inner.txt"), "x\n");
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "clean-outside-")));
    roots.push(outside);
    writeFileSync(join(outside, "target.js"), "x\n");
    symlinkSync(join(outside, "target.js"), join(root, "lib", "link.js"));
    const done = run(root);
    assert.equal(done.status, 0, done.stderr);
    assert.deepEqual(present(root, [...odd, "lib/link.js"]), []);
    assert.ok(existsSync(join(root, "lib", "keepdir.js", "inner.txt")));
    assert.ok(existsSync(join(outside, "target.js")), "the file a removed link points to stays");
  });

  it("accepts the worktree through a symbolic link", () => {
    const root = worktree(["lib/gone.js"]);
    const link = `${root}-link`;
    symlinkSync(root, link, "dir");
    roots.push(link);
    assert.equal(run(link).status, 0);
    assert.ok(!existsSync(join(root, "lib", "gone.js")));
  });

  it("runs in the release build after the sources are in place and before the app is compiled", () => {
    // Whole lines, so a commented-out call does not count.
    const lines = readFileSync(join(repo, "scripts", "release", "build-local.sh"), "utf8").split("\n").map((line) => line.trim());
    const clean = lines.indexOf('"$repo/scripts/isolated.sh" node "$repo/scripts/release/clean-build-output.mjs" "$tree"');
    const sources = lines.findIndex((line) => line.startsWith('git -C "$repo" ls-files -z | rsync'));
    const compile = lines.findIndex((line) => !line.startsWith("#") && line.includes("npm run prepare:app"));
    assert.ok(sources > 0 && compile > 0);
    assert.ok(clean > sources, "after the checkout and the working-tree copy");
    assert.ok(clean < compile, "before prepare:app");
  });

  it("the release build refuses a worktree that holds changes or untracked sources, before it touches anything", () => {
    // The fixture is a repository of its own, not a worktree of this one, so the build cannot go past its checks.
    const build = join(repo, "scripts", "release", "build-local.sh");
    const attempt = (tree: string) => spawnSync("bash", [build, "--ref", "HEAD"], { cwd: bystander || worktree([BYSTANDER_FILE]), encoding: "utf8",
      env: { ...process.env, IMGGEN2_RELEASE_TREE: tree } });
    const commit = (root: string) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "base"]);
    const untracked = worktree(["lib/stray.ts", "lib/built.js"], ["lib/live.ts"]);
    commit(untracked);
    const refusedUntracked = attempt(untracked);
    assert.equal(refusedUntracked.status, 3, refusedUntracked.stderr);
    assert.match(refusedUntracked.stderr, /lib\/stray\.ts/);
    assert.doesNotMatch(refusedUntracked.stderr, /built\.js/, "ignored build output is not a reason to refuse");
    assert.ok(existsSync(join(untracked, "lib", "built.js")), "nothing was cleaned");

    const modified = worktree([], ["lib/live.ts"]);
    commit(modified);
    writeFileSync(join(modified, "lib", "live.ts"), "changed\n");
    assert.equal(attempt(modified).status, 3);
    assert.equal(readFileSync(join(modified, "lib", "live.ts"), "utf8"), "changed\n");
  });
});
