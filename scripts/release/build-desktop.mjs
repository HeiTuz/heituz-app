#!/usr/bin/env node
// Cross-builds the desktop app for Linux on this Mac, apart from the development checkout:
//   node scripts/release/build-desktop.mjs --platform linux [--arch x64|arm64] [--ref <git ref>] [--out <dir>]
//                                          [--stamp <yyyymmddhhmm>] [--dry-run]
// 1. Checks out <ref> (default HEAD) into a separate release worktree (IMGGEN2_LINUX_RELEASE_TREE, default
//    ~/projects/heituz-release-linux). The macOS release worktree (~/projects/heituz-release, IMGGEN2_RELEASE_TREE)
//    is refused: its node_modules are the Mac app's.
// 2. Removes compiled output of an earlier build (clean-build-output.mjs), installs the host's node_modules in the
//    root, ui and desktop, and compiles the server, the CLI and the UI and draws the icons with them. tsc is plain
//    JavaScript, but vite (esbuild, rollup) and sharp load native binaries of this Mac, so they need the host's packages.
// 3. Replaces the root node_modules with the target's production dependencies:
//      npm ci --omit=dev --os=linux --cpu=<arch> --libc=glibc --ignore-scripts
//    npm filters optional packages by the os/cpu/libc that package-lock.json records for them. --libc=glibc is
//    required, because npm cannot tell the libc of a Mac and would otherwise skip every package that names one
//    (sharp's linux packages). Only sharp's entries carry a libc field: @neplex/vectorizer-linux-<arch>-musl has none,
//    so it ships beside the -gnu one (its loader picks -gnu on glibc).
//    --ignore-scripts: better-sqlite3 ships its prebuilds for every platform, and an install script would build for
//    the host. ui and desktop keep the host's packages; only the root node_modules ships in the app.
// 4. Packages a tar.gz with electron-builder (--publish never, npmRebuild off: a rebuild here would compile for the
//    Mac). It downloads the Linux Electron zip (no electronDist). afterPack (desktop/build/after-pack.mjs) fails the
//    build when a native binary of the target is missing.
// 5. Copies HeiTuz-<version>-linux-<arch>.tar.gz and a .sha256 file into --out (default ~/HeiTuz-releases/linux)
//    and prints a JSON summary. The version is <package version>-linux.<UTC yyyymmddhhmm>, the same form as the
//    -local.<stamp> of build-local.sh.
// npm and node run through scripts/isolated.sh (throwaway HOME, no inherited environment); the steps that download
// set IMGGEN2_ALLOW_NETWORK=1. Downloads are cached in IMGGEN2_LINUX_BUILD_CACHE (default
// ~/Library/Caches/heituz-linux-build): npm/ (npm_config_cache), electron/ (the Electron zip, through
// -c.electronDownload.cache: electron-builder hands @electron/get no cache root otherwise, and its default sits in the
// throwaway HOME) and electron-builder/ (ELECTRON_BUILDER_CACHE, its tools). Nothing is uploaded.
// The release tree must be a detached linked worktree of its own: never the development checkout (or a folder inside
// or around it), a worktree on a branch, or one whose node_modules is a symlink (dev worktrees share the main
// checkout's that way, and npm ci would replace them with the target's).
// Every command runs without a shell (execFile/spawn argument arrays).
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, createReadStream, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const PLATFORMS = ["linux"];
export const ARCHES = ["x64", "arm64"];
// Paths electron-builder packages; an untracked file under them in a reused worktree would ship.
export const PACKAGED_PATHS = ["server.ts", "config.ts", "bin", "lib", "routes", "shared", "desktop", "resources", "assets"];

export class UsageError extends Error {}

/** UTC yyyymmddhhmm, the stamp build-local.sh writes with `date -u +%Y%m%d%H%M`. */
export function utcStamp(date) {
  const pad = (n) => String(n).padStart(2, "0");
  return String(date.getUTCFullYear()) + pad(date.getUTCMonth() + 1) + pad(date.getUTCDate()) + pad(date.getUTCHours()) + pad(date.getUTCMinutes());
}

export function stampedVersion(base, platform, stamp) {
  if (!/^\d+\.\d+\.\d+$/.test(base)) throw new UsageError(`package version ${base} is not x.y.z`);
  if (!/^\d{12}$/.test(stamp)) throw new UsageError(`stamp ${stamp} is not yyyymmddhhmm`);
  return `${base}-${platform}.${stamp}`;
}

/** electron-builder's artifactName ${productName}-${version}-${os}-${arch}.${ext} for the tar.gz target. */
export function artifactName(version, platform, arch) {
  return `HeiTuz-${version}-${platform}-${arch}.tar.gz`;
}

function defaultCacheDir(home, platform) {
  return platform === "darwin" ? join(home, "Library", "Caches", "heituz-linux-build") : join(home, ".cache", "heituz-linux-build");
}

const inside = (child, parent) => child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);

/** Options from argv and env. Paths are absolute; nothing on disk is read except to resolve symlinks. */
export function parseArgs(argv, { env = process.env, home = homedir(), hostPlatform = process.platform, now = () => new Date(), realpath = realPathOrSelf, repo = REPO } = {}) {
  const opts = { platform: "", arch: "x64", ref: "HEAD", out: join(home, "HeiTuz-releases", "linux"), stamp: "", dryRun: false };
  const takes = { "--platform": "platform", "--arch": "arch", "--ref": "ref", "--out": "out", "--stamp": "stamp" };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dry-run") { opts.dryRun = true; continue; }
    const key = takes[arg];
    if (!key) throw new UsageError(`unknown argument: ${arg}`);
    const value = argv[i + 1];
    if (value === undefined || value === "" || value.startsWith("--")) throw new UsageError(`${arg} needs a value`);
    opts[key] = value;
    i += 1;
  }
  if (!opts.platform) throw new UsageError("--platform is required (linux)");
  if (!PLATFORMS.includes(opts.platform)) throw new UsageError(`unsupported --platform ${opts.platform}: only ${PLATFORMS.join(", ")}`);
  if (!ARCHES.includes(opts.arch)) throw new UsageError(`unsupported --arch ${opts.arch}: ${ARCHES.join(" or ")}`);
  if (!opts.stamp) opts.stamp = utcStamp(now());
  if (!/^\d{12}$/.test(opts.stamp)) throw new UsageError(`--stamp ${opts.stamp} is not yyyymmddhhmm`);

  const tree = resolve(env.IMGGEN2_LINUX_RELEASE_TREE || join(home, "projects", "heituz-release-linux"));
  const macTrees = [join(home, "projects", "heituz-release")];
  if (env.IMGGEN2_RELEASE_TREE) macTrees.push(resolve(env.IMGGEN2_RELEASE_TREE));
  for (const mac of macTrees) {
    if (realpath(tree) === realpath(mac)) throw new UsageError(`release tree ${tree} is the macOS release worktree; set IMGGEN2_LINUX_RELEASE_TREE to another path`);
  }
  const realTree = realpath(tree), realRepo = realpath(repo);
  if (inside(realTree, realRepo) || inside(realRepo, realTree)) {
    throw new UsageError(`release tree ${tree} is, or is inside or around, the checkout ${repo}; set IMGGEN2_LINUX_RELEASE_TREE to a separate path`);
  }
  const out = resolve(opts.out);
  const feed = join(home, "HeiTuz-releases", "feed");
  if (inside(realpath(out), realpath(feed))) throw new UsageError(`--out ${out} is inside the macOS update feed ${feed}`);
  const cache = resolve(env.IMGGEN2_LINUX_BUILD_CACHE || defaultCacheDir(home, hostPlatform));
  return { ...opts, out, tree, cache };
}

function realPathOrSelf(path) {
  // A path that does not exist yet keeps its resolved spelling, its nearest existing parent its real one.
  let probe = resolve(path);
  const tail = [];
  while (!existsSync(probe)) {
    const parent = dirname(probe);
    if (parent === probe) return resolve(path);
    tail.unshift(basename(probe));
    probe = parent;
  }
  return join(realpathSync.native(probe), ...tail);
}

/**
 * The commands of a build after the worktree is at the commit, in order. `kind` says how a step runs: "isolated"
 * steps go through scripts/isolated.sh (network: true sets IMGGEN2_ALLOW_NETWORK=1), "rm" removes a directory.
 */
export function buildSteps({ repo, tree, cache, platform, arch, version }) {
  const isolated = join(repo, "scripts", "isolated.sh");
  const cacheEnv = [
    `npm_config_cache=${join(cache, "npm")}`,
    `ELECTRON_BUILDER_CACHE=${join(cache, "electron-builder")}`,
  ];
  const npmCi = (...extra) => ["env", ...cacheEnv, "npm", "ci", "--no-audit", "--no-fund", ...extra];
  const step = (label, cwd, args, network = false) => ({ label, kind: "isolated", cmd: isolated, args, cwd, network });
  return [
    step("clean compiled output", tree, ["node", join(repo, "scripts", "release", "clean-build-output.mjs"), tree]),
    step("root node_modules for this host (build tools)", tree, npmCi(), true),
    step("ui node_modules for this host", join(tree, "ui"), npmCi(), true),
    // Electron's own postinstall would fetch the Mac Electron; electron-builder downloads the target's instead.
    step("desktop node_modules for this host", join(tree, "desktop"), npmCi("--ignore-scripts"), true),
    step("compile server, CLI and UI", join(tree, "desktop"), ["npm", "run", "prepare:app"]),
    // The beforeBuild hook (build/ensure-icons.mjs) that draws them in other builds does not run here: electron-builder
    // calls beforeBuild only on its way to rebuilding dependencies (app-builder-lib/out/packager.js, the npmRebuild=false
    // return comes first). It could not load sharp either once the root node_modules is the target's.
    step("draw icons", join(tree, "desktop"), ["node", "scripts/make-icons.mjs"]),
    step(`root node_modules for ${platform}-${arch} (shipped)`, tree,
      npmCi("--omit=dev", `--os=${platform}`, `--cpu=${arch}`, "--libc=glibc", "--ignore-scripts"), true),
    { label: "remove earlier packages", kind: "rm", path: join(tree, "desktop", "dist") },
    step(`package ${platform} ${arch} tar.gz`, join(tree, "desktop"), [
      "env", ...cacheEnv, "node", "node_modules/electron-builder/cli.js",
      `--${platform}`, "tar.gz", `--${arch}`, "--publish", "never",
      "-c.npmRebuild=false", `-c.electronDownload.cache=${join(cache, "electron")}`, `-c.extraMetadata.version=${version}`,
    ], true),
  ];
}

// A caller's Git environment (a hook exports GIT_DIR) would point these commands at another repository.
function gitEnv(env) {
  const out = { ...env };
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"]) delete out[name];
  return out;
}

export function defaultDeps() {
  return {
    git(cwd, args) {
      return execFileSync("git", ["-C", cwd, ...args], { env: gitEnv(process.env), encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] }).trim();
    },
    run(cmd, args, { cwd, network }) {
      const env = gitEnv(process.env);
      if (network) env.IMGGEN2_ALLOW_NETWORK = "1";
      else delete env.IMGGEN2_ALLOW_NETWORK;
      // npm and electron-builder print progress on stdout; it goes to stderr so stdout carries the summary only.
      const result = spawnSync(cmd, args, { cwd, env, stdio: ["ignore", 2, 2] });
      if (result.error) throw result.error;
      if (result.status !== 0) throw new Error(`${basename(cmd)} ${args.join(" ")} exited with ${result.status ?? result.signal}`);
    },
    exists: existsSync,
    readJson: (path) => JSON.parse(readFileSync(path, "utf8")),
    rm: (path) => rmSync(path, { recursive: true, force: true }),
    mkdir: (path) => mkdirSync(path, { recursive: true }),
    copy: copyFileSync,
    rename: renameSync,
    isSymlink: (path) => { try { return lstatSync(path).isSymbolicLink(); } catch { return false; } },
    write: (path, text) => writeFileSync(path, text),
    size: (path) => statSync(path).size,
    sha256: (path) => new Promise((ok, fail) => {
      const hash = createHash("sha256");
      createReadStream(path).on("error", fail).on("data", (chunk) => hash.update(chunk)).on("end", () => ok(hash.digest("hex")));
    }),
    log: (line) => process.stderr.write(`[build-desktop] ${line}\n`),
  };
}

/**
 * Puts the release worktree at `commit`, refusing one with local changes, one of another repository, the main
 * checkout, a worktree on a branch (development worktrees are; the release tree is always detached) and one whose
 * node_modules is a symlink.
 */
export function prepareTree({ repo, tree, commit }, deps) {
  if (deps.exists(join(tree, ".git"))) {
    const common = (cwd) => resolve(cwd, deps.git(cwd, ["rev-parse", "--git-common-dir"]));
    if (common(tree) !== common(repo)) throw new Error(`release tree ${tree} is a worktree of another repository; refusing`);
    if (resolve(tree, deps.git(tree, ["rev-parse", "--git-dir"])) === common(tree)) throw new Error(`release tree ${tree} is the main checkout; refusing`);
    const head = deps.git(tree, ["rev-parse", "--abbrev-ref", "HEAD"]);
    if (head !== "HEAD") throw new Error(`release tree ${tree} is on branch ${head}, a development worktree; refusing (a release tree stays detached)`);
    const linked = ["node_modules", "ui/node_modules", "desktop/node_modules"].filter((dir) => deps.isSymlink(join(tree, dir)));
    if (linked.length) throw new Error(`release tree ${tree} has symlinked ${linked.join(", ")}; refusing (npm ci would replace what they point at)`);
    if (deps.git(tree, ["status", "--porcelain", "--untracked-files=no"])) throw new Error(`release tree ${tree} has local changes; refusing`);
    const stray = deps.git(tree, ["ls-files", "--others", "--exclude-standard", "--", ...PACKAGED_PATHS]);
    if (stray) throw new Error(`release tree ${tree} has untracked files under packaged paths; refusing:\n${stray.split("\n").slice(0, 20).join("\n")}`);
    deps.git(tree, ["checkout", "-q", "--detach", commit]);
  } else if (deps.exists(tree)) {
    throw new Error(`release tree ${tree} exists and is not a git worktree; refusing`);
  } else {
    deps.git(repo, ["worktree", "add", "-q", "--detach", tree, commit]);
  }
}

export async function buildDesktop(opts, { repo, deps = defaultDeps() }) {
  const commit = deps.git(repo, ["rev-parse", "--verify", `${opts.ref}^{commit}`]);
  const base = deps.readJson(join(repo, "package.json")).version;
  // The version comes from the commit being built, read once the tree is there; a dry run reads the checkout's.
  let version = stampedVersion(base, opts.platform, opts.stamp);
  if (opts.dryRun) {
    const steps = buildSteps({ repo, tree: opts.tree, cache: opts.cache, platform: opts.platform, arch: opts.arch, version });
    return { dryRun: true, commit, tree: opts.tree, version, steps };
  }
  prepareTree({ repo, tree: opts.tree, commit }, deps);
  version = stampedVersion(deps.readJson(join(opts.tree, "package.json")).version, opts.platform, opts.stamp);
  deps.log(`building ${version} for ${opts.platform}-${opts.arch} from ${deps.git(opts.tree, ["log", "--oneline", "-1"])}`);
  for (const step of buildSteps({ repo, tree: opts.tree, cache: opts.cache, platform: opts.platform, arch: opts.arch, version })) {
    deps.log(step.label);
    if (step.kind === "rm") deps.rm(step.path);
    else deps.run(step.cmd, step.args, { cwd: step.cwd, network: step.network });
  }
  const name = artifactName(version, opts.platform, opts.arch);
  const built = join(opts.tree, "desktop", "dist", name);
  if (!deps.exists(built)) throw new Error(`electron-builder finished without ${built}`);
  deps.mkdir(opts.out);
  const artifact = join(opts.out, name);
  // Each file appears under its final name in one rename, the checksum after the archive, and an earlier checksum of
  // the same name goes first: a failed copy leaves no archive without (or with a stale) checksum under the final name.
  deps.rm(`${artifact}.sha256`);
  deps.copy(built, `${artifact}.partial`);
  const sha256 = await deps.sha256(`${artifact}.partial`);
  deps.rename(`${artifact}.partial`, artifact);
  // sha256sum -c reads "<hash>  <file name>"; install-desktop.sh checks it next to the archive.
  deps.write(`${artifact}.sha256.partial`, `${sha256}  ${name}\n`);
  deps.rename(`${artifact}.sha256.partial`, `${artifact}.sha256`);
  return { version, commit, platform: opts.platform, arch: opts.arch, artifact, bytes: deps.size(artifact), sha256, unpacked: join(opts.tree, "desktop", "dist", opts.arch === "x64" ? "linux-unpacked" : `linux-${opts.arch}-unpacked`) };
}

async function main() {
  const repo = REPO;
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    process.stderr.write(`${error.message}\nusage: build-desktop.mjs --platform linux [--arch x64|arm64] [--ref <ref>] [--out <dir>] [--stamp <yyyymmddhhmm>] [--dry-run]\n`);
    process.exit(2);
  }
  const result = await buildDesktop(opts, { repo });
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`[build-desktop] ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
