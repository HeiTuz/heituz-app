#!/usr/bin/env node
// Removes compiled output from a release worktree before it is built again:
//   node scripts/release/clean-build-output.mjs <worktree>
// tsc writes each .js next to its .ts, and desktop/electron-builder.yml ships every .js under these paths. A release
// worktree is reused from build to build, so output of a source that has since been deleted or renamed would stay
// behind and ship with the app. Only .js files that Git ignores are removed: tracked files, untracked work and every
// other ignored file (node_modules, ui/dist, local data, .env) are left alone. `npm run build:server` and
// `npm run build:cli` (desktop's prepare:app) write all of it again.
// Git runs through execFile with no shell, so nothing here depends on bash, xargs or rm, and it works on Windows too.
import { execFileSync } from "node:child_process";
import { lstatSync, realpathSync, statSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";

// The same patterns electron-builder packages.
const PATHSPECS = ["server.js", "config.js", ":(glob)bin/**/*.js", ":(glob)lib/**/*.js", ":(glob)routes/**/*.js", ":(glob)shared/**/*.js"];

function fail(message) {
  process.stderr.write(message + "\n");
  process.exit(2);
}

// A caller's Git environment (a hook exports GIT_DIR) would point these commands at another repository.
const env = { ...process.env };
for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"]) delete env[name];
const git = (tree, args) => execFileSync("git", ["-C", tree, ...args], { env, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });

const args = process.argv.slice(2);
if (args.length !== 1 || !args[0]) fail("usage: clean-build-output.mjs <worktree>");
const given = args[0];

let tree;
try {
  tree = realpathSync.native(resolve(given));
  if (!statSync(tree).isDirectory()) throw new Error("not a directory");
} catch {
  fail("not the top of a git worktree: " + given);
}

// A subfolder would work with git -C too, but then the paths below would be read against the wrong directory.
let top;
try {
  top = realpathSync.native(resolve(git(tree, ["rev-parse", "--show-toplevel"]).trim()));
} catch {
  top = "";
}
// Windows paths compare without regard to case; git also prints them with forward slashes, which resolve() undoes.
const same = (a, b) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);
if (!top || !same(top, tree)) fail("not the top of a git worktree: " + given);

// ls-files names files only, so an ignored directory is never removed whole.
const files = git(tree, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--", ...PATHSPECS]).split("\0").filter(Boolean);
for (const file of files) {
  const path = join(tree, ...file.split("/"));
  let entry;
  try {
    entry = lstatSync(path);
  } catch {
    continue;
  }
  if (!entry.isDirectory()) unlinkSync(path);
}
