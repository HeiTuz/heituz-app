import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildIndex, checkFiles, compile, expandBraces, findOverlaps, loadOwnership, ownersOf, shardOf } from "../scripts/ui/lib/ownership.mjs";

// scripts/ui/ownership.json is the machine form of plan v2 5.2 to 5.5; scripts/ui/ownership-check.mjs judges a branch against it.
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ownership = loadOwnership(join(root, "scripts/ui/ownership.json"));
const cli = join(root, "scripts/ui/ownership-check.mjs");
const tracked = () => execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 26 }).split("\0").filter(Boolean);

test("brace and glob matching", () => {
  assert.deepEqual(expandBraces("a/{b,c}/d.{ts,tsx}"), ["a/b/d.ts", "a/b/d.tsx", "a/c/d.ts", "a/c/d.tsx"]);
  assert.deepEqual(expandBraces("x/{a,b{1,2}}"), ["x/a", "x/b1", "x/b2"]);
  const match = compile(["ui/src/components/home/**", "ui/src/styles/agent-*.css", "ui/src/components/{A,B}.tsx"]);
  assert.ok(match("ui/src/components/home/deep/Card.tsx"));
  assert.ok(match("ui/src/styles/agent-cards.css"));
  assert.ok(!match("ui/src/styles/agent/cards.css"), "* does not cross a directory");
  assert.ok(match("ui/src/components/A.tsx") && !match("ui/src/components/C.tsx"));
  assert.throws(() => expandBraces("a/{b"));
});

test("a bundle may change its own files, its own shard and its new ui-<bundle> files", () => {
  const result = checkFiles(ownership, "B4", [
    "ui/src/components/result/ResultInfo.tsx",
    "ui/src/styles/library-viewer.css",
    "ui/src/styles/ui-results.css",
    "ui/src/i18n/uiResults.ts",
    "tests/fixtures/contracts/radius-scale/B4.json",
    "tests/fixtures/contracts/gradient-manifest/B4.json",
    "ui/e2e/flow-result-loop.spec.ts",
  ]);
  assert.deepEqual(result.violations, []);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.ok.length, 7);
});

test("a fake out-of-ownership diff is caught: other bundles, integrator files, protected store files, unowned sources", () => {
  const result = checkFiles(ownership, "B4", [
    "ui/src/components/result/ResultInfo.tsx",
    "ui/src/components/agent/AgentWorkspace.tsx",
    "ui/src/store/useAppStore.ts",
    "ui/src/i18n/ko.json",
    "ui/src/lib/retouch/skin.ts",
    "routes/health.ts",
    "ui/src/components/result/LayersPanel.tsx",
    "tests/fixtures/contracts/radius-scale/B1.json",
    "tests/ui-radius-scale-contract.test.ts",
    "ui/e2e/studio-home.spec.ts",
    "tests/result-actions-render.test.mjs",
  ]);
  const bad = new Map(result.violations.map((item) => [item.file, item.reason]));
  assert.deepEqual([...bad.keys()].sort(), [
    "routes/health.ts",
    "tests/fixtures/contracts/radius-scale/B1.json",
    "tests/ui-radius-scale-contract.test.ts",
    "ui/src/components/agent/AgentWorkspace.tsx",
    "ui/src/components/result/LayersPanel.tsx",
    "ui/src/i18n/ko.json",
    "ui/src/lib/retouch/skin.ts",
    "ui/src/store/useAppStore.ts",
  ]);
  assert.match(bad.get("ui/src/store/useAppStore.ts"), /보호/);
  assert.match(bad.get("ui/src/components/agent/AgentWorkspace.tsx"), /B6/);
  assert.match(bad.get("ui/src/components/result/LayersPanel.tsx"), /B8/, "except: LayersPanel belongs to B8, not B4");
  assert.match(bad.get("ui/src/lib/retouch/skin.ts"), /R/, "the retouch engine belongs to bundle R, not B4");
  assert.match(bad.get("routes/health.ts"), /아무 묶음도/);
  assert.deepEqual(result.warnings.map((item) => item.file).sort(), ["tests/result-actions-render.test.mjs", "ui/e2e/studio-home.spec.ts"], "a test nobody integrates is a warning, not a violation");
  assert.equal(result.ok.length, 1);
});

test("except lists split a directory between bundles", () => {
  assert.equal(checkFiles(ownership, "B9", ["ui/src/components/settings/CreditPlanBody.tsx"]).violations.length, 1);
  assert.equal(checkFiles(ownership, "B9", ["ui/src/components/settings/AccountLoginButton.tsx"]).violations.length, 0);
  assert.equal(checkFiles(ownership, "B7b", ["ui/src/components/node-canvas/NodeRunBar.tsx"]).violations.length, 1);
  assert.equal(checkFiles(ownership, "B7b", ["ui/src/components/node-canvas/NodeInspector.tsx"]).violations.length, 0);
  assert.equal(checkFiles(ownership, "B3a", ["ui/src/components/form/CostLine.tsx"]).violations.length, 1, "CostLine is BC's");
  assert.equal(checkFiles(ownership, "B3a", ["ui/src/components/form/FormRow.tsx"]).violations.length, 0);
});

test("no tracked file is owned twice inside one merge group, and P4 bundles never share a file with the integrators", () => {
  assert.deepEqual(findOverlaps(ownership, tracked()), []);
  // the detector itself: a file two bundles of one group claim is reported (a made-up ownership map, not the real one)
  const clash = { ...ownership, bundles: { ...ownership.bundles, B6: { ...ownership.bundles.B6, owns: [...ownership.bundles.B6.owns, "ui/src/components/home/**"] } } };
  assert.deepEqual(findOverlaps(clash, ["ui/src/components/home/Home.tsx"]).map((item) => [item.group, item.owners]), [["P4w2", ["B5", "B6"]]]);
});

test("groups reference real bundles, each bundle is in its group's merge order once, base tags are the plan's", () => {
  const ids = Object.keys(ownership.bundles);
  for (const [group, info] of Object.entries(ownership.groups)) {
    for (const id of info.mergeOrder) assert.equal(ownership.bundles[id]?.group, group, `${id} is not in group ${group}`);
    assert.match(info.baseTag, /^astryx-p\d/);
  }
  for (const id of ids) {
    const group = ownership.bundles[id].group;
    assert.equal(ownership.groups[group].mergeOrder.filter((item) => item === id).length, 1, `${id} must be in the merge order of ${group} once`);
    assert.ok(ownership.bundles[id].owns.length > 0);
  }
  assert.deepEqual(ownership.groups.P4w2.mergeOrder, ["B4", "B5", "B6", "B3a", "B3b", "B8", "B7a", "B7b"], "plan 5.6 merge order");
  assert.deepEqual(ownership.groups.P4w1b.mergeOrder, ["B2a", "B2b", "B1", "BC", "B10"]);
});

test("shard ids: a P4 bundle's CSS goes to its own shard, everything else to F", () => {
  const index = buildIndex(ownership);
  assert.equal(shardOf(ownership, index, "ui/src/styles/library-viewer.css"), "B4");
  assert.equal(shardOf(ownership, index, "ui/src/styles/controls.css"), "B0");
  assert.equal(shardOf(ownership, index, "ui/src/index.css"), "F");
  assert.equal(shardOf(ownership, index, "ui/src/styles/themes.css"), "F");
  assert.deepEqual(ownersOf(index, "ui/src/styles/library-viewer.css"), ["B4"]);
});

test("grants let a non-P4 lane touch its CSS rows' shard file without owning it, and nothing else", () => {
  const radiusF = "tests/fixtures/contracts/radius-scale/F.json";
  for (const lane of ["P2a", "P2b", "P2d"]) {
    assert.equal(checkFiles(ownership, lane, [radiusF, "tests/fixtures/contracts/gradient-manifest/F.json"]).violations.length, 0, `${lane} may add rows to F`);
  }
  assert.equal(checkFiles(ownership, "P2c-account", [radiusF]).violations.length, 1, "a lane without the grant may not");
  assert.equal(checkFiles(ownership, "P2a", ["tests/fixtures/contracts/radius-scale/B4.json"]).violations.length, 1, "the grant is one file, not the directory");
  assert.equal(checkFiles(ownership, "P3-B", ["tests/fixtures/contracts/radius-scale/B8.json"]).violations.length, 0, "P3-B's ui-edit-session.css rows live in B8's shard");
  // A grant is not ownership: the file keeps its owner and the shard of a file does not move.
  assert.ok(!ownersOf(buildIndex(ownership), radiusF).includes("P2a"));
  assert.equal(shardOf(ownership, buildIndex(ownership), "ui/src/styles/ui-actions.css"), "F");
  assert.equal(shardOf(ownership, buildIndex(ownership), "ui/src/styles/ui-edit-session.css"), "B8");
  // every grant names a real bundle and a shard file that exists
  for (const [lane, patterns] of Object.entries(ownership.grants)) {
    assert.ok(ownership.bundles[lane], `${lane} is not a bundle`);
    for (const pattern of patterns) for (const path of expandBraces(pattern)) assert.ok(tracked().includes(path), `${path} (grant of ${lane}) is not a tracked file`);
  }
});

function run(args, cwd = root) {
  return spawnSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8" });
}

test("the CLI exits 1 on a violation, 0 on a clean list, and --strict makes warnings fail", () => {
  const clean = run(["--bundle", "B4", "--files", "ui/src/components/result/ResultInfo.tsx"]);
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  const dirty = run(["--bundle", "B4", "--files", "ui/src/components/agent/AgentWorkspace.tsx"]);
  assert.equal(dirty.status, 1);
  assert.match(dirty.stdout, /위반 {2}ui\/src\/components\/agent\/AgentWorkspace\.tsx/);
  const warn = run(["--bundle", "B4", "--files", "ui/e2e/studio-home.spec.ts"]);
  assert.equal(warn.status, 0);
  assert.equal(run(["--bundle", "B4", "--files", "ui/e2e/studio-home.spec.ts", "--strict"]).status, 1);
  assert.equal(run(["--bundle", "NOPE", "--files", "a"]).status, 2);
  assert.equal(run([]).status, 2);
  assert.equal(run(["--owner", "ui/src/components/agent/AgentCard.tsx"]).stdout.trim(), "B6");
  // A file of a bundle that merges EARLIER in the same group is the sign of a rebase onto it with the default base: the output says what to pass.
  const mixed = run(["--bundle", "B7b", "--files", "ui/src/components/node-canvas/NodeRunBar.tsx"]);
  assert.equal(mixed.status, 1);
  assert.match(mixed.stdout, /힌트.*B7a.*--base/);
  assert.doesNotMatch(run(["--bundle", "B7a", "--files", "ui/src/components/node-canvas/NodeRunBar.tsx"]).stdout, /힌트/);
  assert.equal(run(["--overlaps"]).status, 0);
});

test("the CLI reads a real git diff: commits since the base tag plus the working tree, deletions included", () => {
  const repo = mkdtempSync(join(tmpdir(), "ownership-check-"));
  try {
    const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: repo, encoding: "utf8" });
    git("init", "-q", "-b", "main");
    for (const file of ["ui/src/components/result/A.tsx", "ui/src/components/agent/Gone.tsx", "ui/src/components/home/H.tsx"]) {
      mkdirSync(dirname(join(repo, file)), { recursive: true });
      writeFileSync(join(repo, file), "x\n");
    }
    git("add", "-A");
    git("commit", "-q", "-m", "base");
    git("tag", "astryx-p4w1");
    writeFileSync(join(repo, "ui/src/components/result/A.tsx"), "y\n");
    git("commit", "-q", "-am", "own change");
    const ok = run(["--bundle", "B4", "--repo", repo], root);
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    git("rm", "-q", "ui/src/components/agent/Gone.tsx");
    git("commit", "-q", "-m", "delete a file B6 owns");
    const deleted = run(["--bundle", "B4", "--repo", repo]);
    assert.equal(deleted.status, 1);
    assert.match(deleted.stdout, /AgentGone|Gone\.tsx/);
    assert.doesNotMatch(deleted.stdout, /힌트/, "B6 merges after B4, so its file is not a rebased-in earlier bundle");
    writeFileSync(join(repo, "ui/src/components/home/H.tsx"), "dirty\n");
    writeFileSync(join(repo, "ui/src/components/home/New.tsx"), "new\n");
    const committedOnly = run(["--bundle", "B4", "--repo", repo, "--committed-only", "--json"]);
    assert.deepEqual(JSON.parse(committedOnly.stdout).violations.map((item) => item.file), ["ui/src/components/agent/Gone.tsx"]);
    const withTree = run(["--bundle", "B4", "--repo", repo, "--json"]);
    assert.deepEqual(JSON.parse(withTree.stdout).violations.map((item) => item.file).sort(), ["ui/src/components/agent/Gone.tsx", "ui/src/components/home/H.tsx", "ui/src/components/home/New.tsx"]);
    assert.equal(run(["--bundle", "B4", "--repo", repo, "--base", "no-such-ref"]).status, 2);
  } finally {
    rmSync(repo, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
