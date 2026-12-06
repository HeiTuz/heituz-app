import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer, type Server } from "node:net";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import {
  artifactName, buildDesktop, buildSteps, parseArgs, prepareTree, stampedVersion, UsageError, utcStamp,
} from "../scripts/release/build-desktop.mjs";
import { sanitizeSettings } from "../desktop/lib/settings.mjs";

/**
 * scripts/release/build-desktop.mjs (Linux cross build on the Mac) and the box kit in scripts/release/linux/. The build
 * is checked through an injected runner: arguments, paths, the version and the order of commands, with no network and
 * no npm. The kit scripts run for real against temporary folders.
 */

const repo = join(import.meta.dirname, "..");
const kit = join(repo, "scripts", "release", "linux");
const roots: string[] = [];
after(() => { for (const dir of roots) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
function tempRoot(prefix: string): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  roots.push(root);
  return root;
}

const HOME = "/home/test";
const parse = (argv: string[], env: Record<string, string> = {}) =>
  parseArgs(argv, { env, home: HOME, hostPlatform: "darwin", now: () => new Date(Date.UTC(2026, 10, 11, 3, 7)), realpath: (p: string) => p, repo: "/home/test/projects/imggen2-desktop" });

describe("build-desktop arguments", () => {
  it("defaults: x64, HEAD, ~/HeiTuz-releases/linux, the linux release tree and a UTC stamp of now", () => {
    assert.deepEqual(parse(["--platform", "linux"]), {
      platform: "linux", arch: "x64", ref: "HEAD", out: "/home/test/HeiTuz-releases/linux", stamp: "202611110307", dryRun: false,
      tree: "/home/test/projects/heituz-release-linux", cache: "/home/test/Library/Caches/heituz-linux-build",
    });
  });

  it("takes arch, ref, out, stamp and the tree and cache from the environment", () => {
    const opts = parse(["--platform", "linux", "--arch", "arm64", "--ref", "main", "--out", "/tmp/out", "--stamp", "202601020304", "--dry-run"],
      { IMGGEN2_LINUX_RELEASE_TREE: "/work/tree", IMGGEN2_LINUX_BUILD_CACHE: "/work/cache" });
    assert.equal(opts.arch, "arm64");
    assert.equal(opts.ref, "main");
    assert.equal(opts.out, "/tmp/out");
    assert.equal(opts.stamp, "202601020304");
    assert.equal(opts.dryRun, true);
    assert.equal(opts.tree, "/work/tree");
    assert.equal(opts.cache, "/work/cache");
  });

  it("refuses what it cannot build or must not touch", () => {
    const refused = [
      [[], {}],
      [["--platform", "darwin"], {}],
      [["--platform", "win32"], {}],
      [["--platform", "linux", "--arch", "ia32"], {}],
      [["--platform", "linux", "--stamp", "2026111103"], {}],
      [["--platform", "linux", "--ref"], {}],
      [["--platform", "linux", "--out", "--dry-run"], {}],
      [["--platform", "linux", "--bogus"], {}],
      // The macOS release worktree, by default path and by IMGGEN2_RELEASE_TREE.
      [["--platform", "linux"], { IMGGEN2_LINUX_RELEASE_TREE: "/home/test/projects/heituz-release" }],
      [["--platform", "linux"], { IMGGEN2_LINUX_RELEASE_TREE: "/x/mac", IMGGEN2_RELEASE_TREE: "/x/mac" }],
      // The macOS update feed.
      [["--platform", "linux", "--out", "/home/test/HeiTuz-releases/feed"], {}],
      [["--platform", "linux", "--out", "/home/test/HeiTuz-releases/feed/linux"], {}],
      // The development checkout itself, a folder inside it, and a folder around it.
      [["--platform", "linux"], { IMGGEN2_LINUX_RELEASE_TREE: "/home/test/projects/imggen2-desktop" }],
      [["--platform", "linux"], { IMGGEN2_LINUX_RELEASE_TREE: "/home/test/projects/imggen2-desktop/release" }],
      [["--platform", "linux"], { IMGGEN2_LINUX_RELEASE_TREE: "/home/test/projects" }],
    ] as const;
    for (const [argv, env] of refused) assert.throws(() => parse([...argv], { ...env }), UsageError, JSON.stringify(argv));
    // A sibling whose name only starts like the feed is not inside it.
    assert.equal(parse(["--platform", "linux", "--out", "/home/test/HeiTuz-releases/feed-linux"]).out, "/home/test/HeiTuz-releases/feed-linux");
    assert.equal(parse(["--platform", "linux"], { IMGGEN2_LINUX_RELEASE_TREE: "/home/test/projects/imggen2-desktop-release" }).tree, "/home/test/projects/imggen2-desktop-release");
  });

  it("compares the trees after resolving symlinks", () => {
    const real = (p: string) => (p === "/link/to/mac" ? "/home/test/projects/heituz-release" : p);
    assert.throws(() => parseArgs(["--platform", "linux"], { env: { IMGGEN2_LINUX_RELEASE_TREE: "/link/to/mac" }, home: HOME, realpath: real, repo: "/r" }), UsageError);
    const dev = (p: string) => (p === "/link/to/dev" ? "/r" : p);
    assert.throws(() => parseArgs(["--platform", "linux"], { env: { IMGGEN2_LINUX_RELEASE_TREE: "/link/to/dev" }, home: HOME, realpath: dev, repo: "/r" }), UsageError);
  });
});

describe("build-desktop version", () => {
  it("stamps <package version>-linux.<UTC yyyymmddhhmm>, the form build-local.sh uses with -local", () => {
    assert.equal(utcStamp(new Date(Date.UTC(2026, 0, 2, 3, 4, 59))), "202601020304");
    assert.equal(stampedVersion("3.26.2", "linux", "202611110307"), "3.26.2-linux.202611110307");
    assert.equal(artifactName("3.26.2-linux.202611110307", "linux", "x64"), "HeiTuz-3.26.2-linux.202611110307-linux-x64.tar.gz");
    assert.throws(() => stampedVersion("3.26.2-beta", "linux", "202611110307"), UsageError);
    assert.throws(() => stampedVersion("3.26.2", "linux", "20261111"), UsageError);
    const local = readFileSync(join(repo, "scripts", "release", "build-local.sh"), "utf8");
    assert.match(local, /version="\$base-local\.\$\(date -u \+%Y%m%d%H%M\)"/);
  });
});

describe("build-desktop commands", () => {
  const steps = buildSteps({ repo: "/r", tree: "/t", cache: "/c", platform: "linux", arch: "x64", version: "3.26.2-linux.202611110307" });

  it("builds with the host's packages, then installs the target's production packages, then packages", () => {
    assert.deepEqual(steps.map((s) => [s.label, s.cwd ?? s.path, s.network ?? null]), [
      ["clean compiled output", "/t", false],
      ["root node_modules for this host (build tools)", "/t", true],
      ["ui node_modules for this host", "/t/ui", true],
      ["desktop node_modules for this host", "/t/desktop", true],
      ["compile server, CLI and UI", "/t/desktop", false],
      ["draw icons", "/t/desktop", false],
      ["root node_modules for linux-x64 (shipped)", "/t", true],
      ["remove earlier packages", "/t/desktop/dist", null],
      ["package linux x64 tar.gz", "/t/desktop", true],
    ]);
    for (const step of steps.filter((s) => s.kind === "isolated")) assert.equal(step.cmd, "/r/scripts/isolated.sh");
  });

  it("passes the exact npm, prepare and electron-builder arguments", () => {
    const cache = ["env", "npm_config_cache=/c/npm", "ELECTRON_BUILDER_CACHE=/c/electron-builder"];
    assert.deepEqual(steps[0].args, ["node", "/r/scripts/release/clean-build-output.mjs", "/t"]);
    assert.deepEqual(steps[1].args, [...cache, "npm", "ci", "--no-audit", "--no-fund"]);
    assert.deepEqual(steps[3].args, [...cache, "npm", "ci", "--no-audit", "--no-fund", "--ignore-scripts"]);
    assert.deepEqual(steps[4].args, ["npm", "run", "prepare:app"]);
    assert.deepEqual(steps[5].args, ["node", "scripts/make-icons.mjs"]);
    assert.deepEqual(steps[6].args, [...cache, "npm", "ci", "--no-audit", "--no-fund", "--omit=dev", "--os=linux", "--cpu=x64", "--libc=glibc", "--ignore-scripts"]);
    assert.deepEqual(steps[8].args, [...cache, "node", "node_modules/electron-builder/cli.js", "--linux", "tar.gz", "--x64", "--publish", "never",
      "-c.npmRebuild=false", "-c.electronDownload.cache=/c/electron", "-c.extraMetadata.version=3.26.2-linux.202611110307"]);
    // No electronDist: electron-builder downloads the target's Electron instead of using the Mac one in desktop/node_modules.
    assert.ok(!steps.some((s) => (s.args ?? []).some((a: string) => a.includes("electronDist"))));
  });

  it("uses the arch it is given", () => {
    const arm = buildSteps({ repo: "/r", tree: "/t", cache: "/c", platform: "linux", arch: "arm64", version: "1.0.0-linux.202601010000" });
    assert.ok(arm[6].args.includes("--cpu=arm64"));
    assert.ok(arm[8].args.includes("--arm64"));
  });

  it("prepare:app is what desktop/package.json compiles with", () => {
    const desktop = JSON.parse(readFileSync(join(repo, "desktop", "package.json"), "utf8"));
    assert.equal(desktop.scripts["prepare:app"], "cd .. && npm run build:server && npm run build:cli && npm run ui:build");
  });
});

type Call = [string, ...unknown[]];
function fakeDeps({ treeExists = false, git = {} as Record<string, string> } = {}) {
  const calls: Call[] = [];
  const files = new Set<string>();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a stand-in for the script's fs/child_process helpers
  const deps: any = {
    git(cwd: string, args: string[]) {
      calls.push(["git", cwd, ...args]);
      const key = args.join(" ");
      if (key in git) return git[key];
      if (args[0] === "rev-parse" && args[1] === "--verify") return "abc123";
      if (args[0] === "rev-parse" && args[1] === "--git-common-dir") return "/repo/.git";
      if (args[0] === "rev-parse" && args[1] === "--git-dir") return cwd === "/t" ? "/repo/.git/worktrees/t" : "/repo/.git";
      if (args[0] === "rev-parse" && args[1] === "--abbrev-ref") return "HEAD";
      if (args[0] === "log") return "abc123 subject";
      return "";
    },
    run(_cmd: string, args: string[], opts: { cwd: string; network: boolean }) {
      calls.push(["run", opts.cwd, opts.network, ...args.filter((a) => !/^[A-Za-z_]+=/.test(a))]);
      if (args.includes("node_modules/electron-builder/cli.js")) files.add("/t/desktop/dist/HeiTuz-3.26.2-linux.202611110307-linux-x64.tar.gz");
    },
    exists: (path: string) => files.has(path) || (treeExists && (path === "/t/.git" || path === "/t")),
    readJson: (path: string) => { calls.push(["readJson", path]); return { version: "3.26.2" }; },
    rm: (path: string) => calls.push(["rm", path]),
    mkdir: (path: string) => calls.push(["mkdir", path]),
    copy: (from: string, to: string) => calls.push(["copy", from, to]),
    rename: (from: string, to: string) => calls.push(["rename", from, to]),
    isSymlink: () => false,
    write: (path: string, text: string) => calls.push(["write", path, text]),
    size: () => 1234,
    sha256: async () => "f".repeat(64),
    log: () => {},
  };
  return { deps, calls };
}
const opts = { platform: "linux", arch: "x64", ref: "HEAD", out: "/o", stamp: "202611110307", dryRun: false, tree: "/t", cache: "/c" };

describe("build-desktop run", () => {
  it("adds a new worktree at the commit, runs every step in order and writes the archive and its checksum", async () => {
    const { deps, calls } = fakeDeps();
    const result = await buildDesktop(opts, { repo: "/repo", deps });
    assert.deepEqual(calls.filter((c) => c[0] === "git" && c[2] === "worktree"), [["git", "/repo", "worktree", "add", "-q", "--detach", "/t", "abc123"]]);
    const order = calls.map((c) => (c[0] === "run" ? `run ${c[1]} ${c[2]} ${(c as string[]).slice(3).join(" ")}` : c[0] === "git" ? `git ${(c as string[]).slice(2).join(" ")}` : `${c[0]} ${c[1]}`));
    assert.deepEqual(order, [
      "git rev-parse --verify HEAD^{commit}",
      "readJson /repo/package.json",
      "git worktree add -q --detach /t abc123",
      "readJson /t/package.json",
      "git log --oneline -1",
      "run /t false node /repo/scripts/release/clean-build-output.mjs /t",
      "run /t true env npm ci --no-audit --no-fund",
      "run /t/ui true env npm ci --no-audit --no-fund",
      "run /t/desktop true env npm ci --no-audit --no-fund --ignore-scripts",
      "run /t/desktop false npm run prepare:app",
      "run /t/desktop false node scripts/make-icons.mjs",
      "run /t true env npm ci --no-audit --no-fund --omit=dev --os=linux --cpu=x64 --libc=glibc --ignore-scripts",
      "rm /t/desktop/dist",
      "run /t/desktop true env node node_modules/electron-builder/cli.js --linux tar.gz --x64 --publish never -c.npmRebuild=false -c.electronDownload.cache=/c/electron -c.extraMetadata.version=3.26.2-linux.202611110307",
      "mkdir /o",
      "rm /o/HeiTuz-3.26.2-linux.202611110307-linux-x64.tar.gz.sha256",
      "copy /t/desktop/dist/HeiTuz-3.26.2-linux.202611110307-linux-x64.tar.gz",
      "rename /o/HeiTuz-3.26.2-linux.202611110307-linux-x64.tar.gz.partial",
      "write /o/HeiTuz-3.26.2-linux.202611110307-linux-x64.tar.gz.sha256.partial",
      "rename /o/HeiTuz-3.26.2-linux.202611110307-linux-x64.tar.gz.sha256.partial",
    ]);
    assert.deepEqual(calls.filter((c) => c[0] === "copy" || c[0] === "rename").map((c) => c.slice(1)), [
      ["/t/desktop/dist/HeiTuz-3.26.2-linux.202611110307-linux-x64.tar.gz", "/o/HeiTuz-3.26.2-linux.202611110307-linux-x64.tar.gz.partial"],
      ["/o/HeiTuz-3.26.2-linux.202611110307-linux-x64.tar.gz.partial", "/o/HeiTuz-3.26.2-linux.202611110307-linux-x64.tar.gz"],
      ["/o/HeiTuz-3.26.2-linux.202611110307-linux-x64.tar.gz.sha256.partial", "/o/HeiTuz-3.26.2-linux.202611110307-linux-x64.tar.gz.sha256"],
    ]);
    assert.deepEqual(calls.find((c) => c[0] === "write"), ["write", "/o/HeiTuz-3.26.2-linux.202611110307-linux-x64.tar.gz.sha256.partial", `${"f".repeat(64)}  HeiTuz-3.26.2-linux.202611110307-linux-x64.tar.gz\n`]);
    assert.deepEqual(result, {
      version: "3.26.2-linux.202611110307", commit: "abc123", platform: "linux", arch: "x64",
      artifact: "/o/HeiTuz-3.26.2-linux.202611110307-linux-x64.tar.gz", bytes: 1234, sha256: "f".repeat(64), unpacked: "/t/desktop/dist/linux-unpacked",
    });
  });

  it("a dry run lists the steps and changes nothing", async () => {
    const { deps, calls } = fakeDeps();
    const result = await buildDesktop({ ...opts, dryRun: true }, { repo: "/repo", deps });
    assert.equal(result.dryRun, true);
    assert.equal(result.steps.length, 9);
    assert.deepEqual(calls.map((c) => c[0]), ["git", "readJson"]);
  });

  it("fails when electron-builder leaves no archive", async () => {
    const { deps } = fakeDeps();
    deps.run = () => {};
    await assert.rejects(buildDesktop(opts, { repo: "/repo", deps }), /finished without/);
  });

  it("reuses a clean worktree of the same repository and refuses any other", () => {
    const reuse = fakeDeps({ treeExists: true });
    prepareTree({ repo: "/repo", tree: "/t", commit: "abc123" }, reuse.deps);
    assert.deepEqual(reuse.calls.at(-1), ["git", "/t", "checkout", "-q", "--detach", "abc123"]);

    const dirty = fakeDeps({ treeExists: true, git: { "status --porcelain --untracked-files=no": " M lib/x.ts" } });
    assert.throws(() => prepareTree({ repo: "/repo", tree: "/t", commit: "abc123" }, dirty.deps), /local changes/);
    const stray = fakeDeps({ treeExists: true, git: { "ls-files --others --exclude-standard -- server.ts config.ts bin lib routes shared desktop resources assets": "lib/new.ts" } });
    assert.throws(() => prepareTree({ repo: "/repo", tree: "/t", commit: "abc123" }, stray.deps), /untracked files/);
    const other = fakeDeps({ treeExists: true });
    other.deps.git = (cwd: string, args: string[]) => (args[1] === "--git-common-dir" ? (cwd === "/t" ? "/elsewhere/.git" : "/repo/.git") : "");
    assert.throws(() => prepareTree({ repo: "/repo", tree: "/t", commit: "abc123" }, other.deps), /another repository/);
    const main = fakeDeps({ treeExists: true });
    const mainGit = main.deps.git;
    main.deps.git = (cwd: string, args: string[]) => (args[1] === "--git-dir" ? "/repo/.git" : mainGit(cwd, args));
    assert.throws(() => prepareTree({ repo: "/repo", tree: "/t", commit: "abc123" }, main.deps), /main checkout/);
    const branch = fakeDeps({ treeExists: true, git: { "rev-parse --abbrev-ref HEAD": "claude/linux-stage2" } });
    assert.throws(() => prepareTree({ repo: "/repo", tree: "/t", commit: "abc123" }, branch.deps), /on branch/);
    const shared = fakeDeps({ treeExists: true });
    shared.deps.isSymlink = (path: string) => path === "/t/node_modules";
    assert.throws(() => prepareTree({ repo: "/repo", tree: "/t", commit: "abc123" }, shared.deps), /symlinked node_modules/);
    for (const refused of [main, branch, shared]) assert.ok(!refused.calls.some((c) => c[0] === "git" && c[2] === "checkout"));
    const plain = fakeDeps();
    plain.deps.exists = (path: string) => path === "/t";
    assert.throws(() => prepareTree({ repo: "/repo", tree: "/t", commit: "abc123" }, plain.deps), /not a git worktree/);
  });
});

describe("box settings preset", () => {
  it("uses the desktop's own setting keys and values, unchanged by the settings store", () => {
    const preset = JSON.parse(readFileSync(join(kit, "desktop-settings.box.json"), "utf8"));
    assert.deepEqual(preset, { port: 47333, existingServer: "attach", keepRunningOnClose: false, autoUpdate: false, openAtLogin: false });
    const stored = sanitizeSettings(preset);
    for (const [key, value] of Object.entries(preset)) assert.equal(stored[key], value, key);
  });
});

const bash = (script: string, args: string[], env: Record<string, string>) =>
  spawnSync("bash", [join(kit, script), ...args], { encoding: "utf8", env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: env.HOME ?? "/nonexistent", ...env } });

describe("box kit scripts", () => {
  it("parse with bash -n", () => {
    for (const script of ["install-desktop.sh", "switch-desktop.sh", "run-desktop.sh"]) {
      const done = spawnSync("bash", ["-n", join(kit, script)], { encoding: "utf8" });
      assert.equal(done.status, 0, `${script}: ${done.stderr}`);
    }
  });

  function fakeRelease(root: string, version: string, exe = "heituz-desktop") {
    const dir = join(root, version);
    mkdirSync(join(dir, "resources", "app"), { recursive: true });
    writeFileSync(join(dir, "resources", "app", "package.json"), "{}");
    writeFileSync(join(dir, exe), "#!/bin/sh\necho \"args:$*\"\necho \"sandbox:${ELECTRON_DISABLE_SANDBOX-unset}\"\n");
    chmodSync(join(dir, exe), 0o755);
  }

  it("install-desktop checks the SHA-256, unpacks into <root>/<version> and does not switch", () => {
    const work = tempRoot("imggen2-kit-install-");
    const stage = join(work, "stage");
    fakeRelease(stage, "HeiTuz-3.26.2-linux.202611110307");
    const archive = join(work, "HeiTuz-3.26.2-linux.202611110307-linux-x64.tar.gz");
    assert.equal(spawnSync("tar", ["-czf", archive, "-C", stage, "HeiTuz-3.26.2-linux.202611110307"]).status, 0);
    const sum = createHash("sha256").update(readFileSync(archive)).digest("hex");
    const root = join(work, "releases");
    const env = { IMGGEN2_DESKTOP_ROOT: root, IMGGEN2_DESKTOP_HOST_ARCH: "x86_64" };

    const noSum = bash("install-desktop.sh", [archive], env);
    assert.equal(noSum.status, 2, noSum.stderr);
    const wrong = bash("install-desktop.sh", [archive, "--sha256", "0".repeat(64)], env);
    assert.equal(wrong.status, 5, wrong.stderr);
    assert.equal(existsSync(join(root, "3.26.2-linux.202611110307")), false);
    const otherArch = bash("install-desktop.sh", [archive, "--sha256", sum], { ...env, IMGGEN2_DESKTOP_HOST_ARCH: "aarch64" });
    assert.equal(otherArch.status, 2, otherArch.stderr);

    writeFileSync(`${archive}.sha256`, `${sum}  HeiTuz-3.26.2-linux.202611110307-linux-x64.tar.gz\n`);
    const done = bash("install-desktop.sh", [archive], env);
    assert.equal(done.status, 0, done.stderr);
    assert.ok(existsSync(join(root, "3.26.2-linux.202611110307", "heituz-desktop")));
    assert.equal(existsSync(join(root, "current")), false);
    const installed = statSync(join(root, "3.26.2-linux.202611110307")).mtimeMs;
    const again = bash("install-desktop.sh", [archive], env);
    assert.equal(again.status, 0, again.stderr);
    assert.equal(statSync(join(root, "3.26.2-linux.202611110307")).mtimeMs, installed);
  });

  it("install-desktop also accepts an archive built before the rename (imggen2-desktop)", () => {
    const work = tempRoot("imggen2-kit-install-old-");
    const stage = join(work, "stage");
    fakeRelease(stage, "ImgGen2-3.26.3-linux.202611100000", "imggen2-desktop");
    const archive = join(work, "ImgGen2-3.26.3-linux.202611100000-linux-x64.tar.gz");
    assert.equal(spawnSync("tar", ["-czf", archive, "-C", stage, "ImgGen2-3.26.3-linux.202611100000"]).status, 0);
    const sum = createHash("sha256").update(readFileSync(archive)).digest("hex");
    const root = join(work, "releases");
    const done = bash("install-desktop.sh", [archive, "--sha256", sum], { IMGGEN2_DESKTOP_ROOT: root, IMGGEN2_DESKTOP_HOST_ARCH: "x86_64" });
    assert.equal(done.status, 0, done.stderr);
    assert.ok(existsSync(join(root, "3.26.3-linux.202611100000", "imggen2-desktop")));
  });

  it("switch-desktop replaces current in one rename, records previous and rolls back", () => {
    const root = tempRoot("imggen2-kit-switch-");
    fakeRelease(root, "1.0.0-linux.202601010000");
    fakeRelease(root, "1.1.0-linux.202602010000");
    const env = { IMGGEN2_DESKTOP_ROOT: root };
    const status = (args: string[]) => bash("switch-desktop.sh", args, env);

    assert.equal(status(["9.9.9"]).status, 3);
    assert.equal(status(["../x"]).status, 2);
    assert.equal(status(["--rollback"]).status, 3);

    assert.equal(status(["1.0.0-linux.202601010000"]).status, 0);
    assert.equal(readlinkSync(join(root, "current")), "1.0.0-linux.202601010000");
    assert.equal(existsSync(join(root, ".previous")), false);

    const second = status(["1.1.0-linux.202602010000"]);
    assert.equal(second.status, 0, second.stderr);
    assert.equal(readlinkSync(join(root, "current")), "1.1.0-linux.202602010000");
    assert.equal(readFileSync(join(root, ".previous"), "utf8"), "1.0.0-linux.202601010000\n");
    // The rename replaced the link: nothing was moved into the release folder it named.
    assert.equal(existsSync(join(root, "1.0.0-linux.202601010000", ".current.next")), false);
    assert.equal(existsSync(join(root, "1.0.0-linux.202601010000", "1.1.0-linux.202602010000")), false);

    assert.equal(status(["--rollback"]).status, 0);
    assert.equal(readlinkSync(join(root, "current")), "1.0.0-linux.202601010000");
    assert.equal(status(["--rollback"]).status, 0);
    assert.equal(readlinkSync(join(root, "current")), "1.1.0-linux.202602010000");
    assert.equal(status(["1.1.0-linux.202602010000"]).status, 0);
    assert.equal(readlinkSync(join(root, "current")), "1.1.0-linux.202602010000");
    assert.equal(readFileSync(join(root, ".previous"), "utf8"), "1.0.0-linux.202601010000\n");
    assert.match(status(["--status"]).stdout, /current: 1\.1\.0-linux\.202602010000\nprevious: 1\.0\.0-linux\.202601010000/);
  });

  it("switch-desktop rolls back across the rename to a release that ships imggen2-desktop", () => {
    const root = tempRoot("imggen2-kit-switch-old-");
    fakeRelease(root, "3.26.3", "imggen2-desktop");
    fakeRelease(root, "3.27.0");
    const env = { IMGGEN2_DESKTOP_ROOT: root };
    assert.equal(bash("switch-desktop.sh", ["3.26.3"], env).status, 0);
    assert.equal(bash("switch-desktop.sh", ["3.27.0"], env).status, 0);
    assert.equal(bash("switch-desktop.sh", ["--rollback"], env).status, 0);
    assert.equal(readlinkSync(join(root, "current")), "3.26.3");
    // run-desktop starts the old name too (no display and no server check: only the resolved executable matters).
    const run = bash("run-desktop.sh", ["--no-seed-settings", "--allow-own-server"], { ...env, DISPLAY: ":0" });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /args:/);
  });

  it("switch-desktop refuses a current that is not a symlink", () => {
    const root = tempRoot("imggen2-kit-switch-dir-");
    fakeRelease(root, "1.0.0-linux.202601010000");
    mkdirSync(join(root, "current"));
    assert.equal(bash("switch-desktop.sh", ["1.0.0-linux.202601010000"], { IMGGEN2_DESKTOP_ROOT: root }).status, 3);
  });

  function runFixture(prefix: string) {
    const work = tempRoot(prefix);
    const root = join(work, "releases");
    fakeRelease(root, "1.0.0-linux.202601010000");
    symlinkSync("1.0.0-linux.202601010000", join(root, "current"));
    const config = join(work, "config");
    return { work, config, settings: join(config, "HeiTuz", "desktop-settings.json"), env: { IMGGEN2_DESKTOP_ROOT: root, XDG_CONFIG_HOME: config, HOME: work } };
  }
  const preset = () => JSON.parse(readFileSync(join(kit, "desktop-settings.box.json"), "utf8"));

  it("run-desktop needs a display, keeps the sandbox unless asked, and seeds the box settings once", () => {
    const { config, settings, env } = runFixture("imggen2-kit-run-");

    const headless = bash("run-desktop.sh", [], env);
    assert.equal(headless.status, 3);
    assert.equal(existsSync(join(config, "HeiTuz")), false);

    const optIn = bash("run-desktop.sh", ["--no-sandbox", "--allow-own-server", "--trace"], { ...env, DISPLAY: ":0" });
    assert.equal(optIn.status, 0, optIn.stderr);
    assert.match(optIn.stdout, /args:--no-sandbox --trace\nsandbox:1/);
    assert.deepEqual(JSON.parse(readFileSync(settings, "utf8")), preset());

    writeFileSync(settings, "{\"existingServer\":\"ask\"}\n");
    const env2 = bash("run-desktop.sh", ["--no-seed-settings", "--allow-own-server"], { ...env, WAYLAND_DISPLAY: "wayland-0", ELECTRON_DISABLE_SANDBOX: "1" });
    assert.equal(env2.status, 0, env2.stderr);
    assert.match(env2.stdout, /args:--no-sandbox\nsandbox:1/);
    // A settings file that would let the app offer a takeover stops the wrapper and is left as it is.
    const asks = bash("run-desktop.sh", ["--allow-own-server"], { ...env, DISPLAY: ":0" });
    assert.equal(asks.status, 6, asks.stderr);
    assert.equal(asks.stdout, "");
    assert.equal(readFileSync(settings, "utf8"), "{\"existingServer\":\"ask\"}\n");
  });

  it("run-desktop finds its preset through a symlink and stops when the preset is missing", () => {
    const { work, settings, env } = runFixture("imggen2-kit-run-link-");
    const bin = join(work, "bin");
    mkdirSync(bin);
    symlinkSync(join(kit, "run-desktop.sh"), join(bin, "run-desktop.sh"));
    const linked = spawnSync("bash", [join(bin, "run-desktop.sh"), "--allow-own-server"], { encoding: "utf8", env: { PATH: process.env.PATH ?? "/usr/bin:/bin", ...env, DISPLAY: ":0" } });
    assert.equal(linked.status, 0, linked.stderr);
    assert.deepEqual(JSON.parse(readFileSync(settings, "utf8")), preset());

    const lone = runFixture("imggen2-kit-run-lone-");
    const copy = join(lone.work, "run-desktop.sh");
    writeFileSync(copy, readFileSync(join(kit, "run-desktop.sh")));
    const missing = spawnSync("bash", [copy, "--allow-own-server"], { encoding: "utf8", env: { PATH: process.env.PATH ?? "/usr/bin:/bin", ...lone.env, DISPLAY: ":0" } });
    assert.equal(missing.status, 6, missing.stderr);
    assert.equal(existsSync(lone.settings), false);
  });

  it("run-desktop treats any ELECTRON_DISABLE_SANDBOX other than 1 as unset", (t) => {
    // /proc is Linux only; elsewhere the user-namespace probes read as available and no sandbox flag is added.
    if (process.platform === "linux") { t.skip("the user-namespace probes read this machine's /proc"); return; }
    const { env } = runFixture("imggen2-kit-run-sandbox-");
    for (const value of ["0", "", "true"]) {
      const done = bash("run-desktop.sh", ["--no-seed-settings", "--allow-own-server", "x"], { ...env, DISPLAY: ":0", ELECTRON_DISABLE_SANDBOX: value });
      assert.equal(done.status, 0, done.stderr);
      // The fake app prints "unset" when the variable does not reach it at all.
      assert.match(done.stdout, /args:x\nsandbox:unset\n/, JSON.stringify(value));
    }
    const plain = bash("run-desktop.sh", ["--no-seed-settings", "--allow-own-server", "x"], { ...env, DISPLAY: ":0" });
    assert.match(plain.stdout, /args:x\nsandbox:unset\n/);
  });

  it("run-desktop starts only while a server listens on the settings' port, unless --allow-own-server", async () => {
    const { settings, env } = runFixture("imggen2-kit-run-server-");
    const listen = () => new Promise<Server>((ok) => { const server = createServer(); server.listen(0, "127.0.0.1", () => ok(server)); });
    const server = await listen();
    const port = (server.address() as { port: number }).port;
    mkdirSync(join(settings, ".."), { recursive: true });
    writeFileSync(settings, JSON.stringify({ ...preset(), port }));
    try {
      // The kernel completes the connection from the listen backlog while spawnSync blocks this thread.
      const up = bash("run-desktop.sh", [], { ...env, DISPLAY: ":0" });
      assert.equal(up.status, 0, up.stderr);
    } finally {
      await new Promise((ok) => server.close(ok));
    }
    const down = bash("run-desktop.sh", [], { ...env, DISPLAY: ":0" });
    assert.equal(down.status, 7, down.stderr);
    assert.equal(down.stdout, "");
    const own = bash("run-desktop.sh", ["--allow-own-server"], { ...env, DISPLAY: ":0" });
    assert.equal(own.status, 0, own.stderr);
  });
});
