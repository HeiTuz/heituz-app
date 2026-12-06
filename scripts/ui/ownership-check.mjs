#!/usr/bin/env node
// 현재 브랜치의 변경이 묶음의 소유 경로 안인지 판정한다(계획 v2 5.1~5.5, 데이터는 scripts/ui/ownership.json).
//   node scripts/ui/ownership-check.mjs --bundle B4                 # 기준 태그(그룹의 baseTag)와의 merge-base 에서 HEAD 까지 + 작업 트리
//   node scripts/ui/ownership-check.mjs --bundle B4 --base astryx-p4w1
//   node scripts/ui/ownership-check.mjs --bundle B7b --base <리베이스한 지점>  # 같은 웨이브의 앞 묶음 병합분을 리베이스로 받았다면 그 지점(커밋 또는 브랜치)을 준다
//   node scripts/ui/ownership-check.mjs --bundle B4 --committed-only  # 작업 트리(미커밋·untracked)는 보지 않는다
//   node scripts/ui/ownership-check.mjs --bundle B4 --files a.ts,b.css # git 대신 목록을 직접 판정(--files-from <파일|-> 도 된다)
//   node scripts/ui/ownership-check.mjs --list | --owner <경로> | --overlaps   (--repo <디렉터리> 는 git 을 다른 체크아웃에서 읽는다)
// 종료 코드: 0 통과(경고는 출력만), 1 위반(--strict 면 경고도), 2 사용법·git 오류.
// 판정은 scripts/ui/lib/ownership.mjs 에 있다. 경고(다른 묶음의 시험·e2e 선택자 줄 수정)는 handoff 의 "영향 spec" 표에 적어라.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildIndex, checkFiles, findOverlaps, loadOwnership, ownersOf } from "./lib/ownership.mjs";

const scriptRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const ownershipPath = join(scriptRoot, "scripts/ui/ownership.json");
let repoRoot = scriptRoot;

const git = (args) => execFileSync("git", args, { cwd: repoRoot, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

function fail(message, code = 2) {
  console.error(message);
  process.exit(code);
}

function parseArgs(argv) {
  const options = { flags: new Set(), values: {} };
  const valued = new Set(["--bundle", "--base", "--files", "--files-from", "--owner", "--repo"]);
  for (let at = 0; at < argv.length; at += 1) {
    const arg = argv[at];
    if (valued.has(arg)) {
      if (argv[at + 1] === undefined) fail(`${arg} 에 값이 없습니다.`);
      options.values[arg] = argv[(at += 1)];
    } else if (["--list", "--overlaps", "--strict", "--committed-only", "--json", "--help", "-h"].includes(arg)) options.flags.add(arg);
    else fail(`알 수 없는 인자: ${arg}`);
  }
  return options;
}

function gitTrackedFiles() {
  return git(["ls-files", "-z"]).split("\0").filter(Boolean);
}

function refExists(ref) {
  try {
    git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}

/** HEAD 가 기준과 갈라진 이후 바뀐 경로(삭제·추가·이름 바꿈은 양쪽 경로 모두)와, 켜져 있으면 작업 트리의 변경. */
function changedFiles(base, includeWorktree) {
  const mergeBase = git(["merge-base", base, "HEAD"]).trim();
  const files = new Set(git(["diff", "--name-only", "--no-renames", "-z", mergeBase, "HEAD"]).split("\0").filter(Boolean));
  if (includeWorktree) {
    const status = git(["status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames"]).split("\0").filter(Boolean);
    for (const entry of status) files.add(entry.slice(3));
  }
  return [...files];
}

function printVerdict(bundleId, ownership, result, baseLabel) {
  const bundle = ownership.bundles[bundleId];
  console.log(`묶음 ${bundleId} (${bundle.title}) · 그룹 ${bundle.group} · 기준 ${baseLabel}`);
  console.log(`변경 ${result.ok.length + result.warnings.length + result.violations.length}개: 소유 안 ${result.ok.length}, 경고 ${result.warnings.length}, 위반 ${result.violations.length}`);
  for (const item of result.violations) console.log(`  위반  ${item.file}  - ${item.reason}`);
  for (const item of result.warnings) console.log(`  경고  ${item.file}  - ${item.reason}`);
  // 기본 기준은 그룹 기준 태그라서, 리베이스로 같은 그룹의 앞 묶음 병합분을 받았다면 그 묶음의 파일이 내 변경으로 섞여 나온다.
  const order = ownership.groups[bundle.group]?.mergeOrder ?? [];
  const earlier = new Set(order.slice(0, Math.max(order.indexOf(bundleId), 0)));
  const mixedIn = result.violations.filter((item) => item.owners.some((owner) => earlier.has(owner)));
  if (mixedIn.length > 0) {
    console.log(`  힌트  위반 ${mixedIn.length}개가 같은 그룹의 다른 묶음(${[...new Set(mixedIn.flatMap((item) => item.owners.filter((owner) => earlier.has(owner))))].join(", ")}) 소유다. 그 묶음의 병합분을 리베이스로 받았다면 --base <리베이스한 지점> 으로 다시 돌려라.`);
  }
}

function main() {
  const { flags, values } = parseArgs(process.argv.slice(2));
  if (flags.has("--help") || flags.has("-h")) {
    console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1, 12).map((line) => line.replace(/^\/\/ ?/, "")).join("\n"));
    return;
  }
  if (values["--repo"]) repoRoot = resolve(values["--repo"]);
  const ownership = loadOwnership(ownershipPath);
  if (flags.has("--list")) {
    for (const [id, bundle] of Object.entries(ownership.bundles)) console.log(`${id.padEnd(5)} ${bundle.group.padEnd(6)} ${bundle.title}`);
    return;
  }
  if (values["--owner"]) {
    const owners = ownersOf(buildIndex(ownership), values["--owner"]);
    console.log(owners.length ? owners.join(" ") : "(소유자 없음)");
    return;
  }
  if (flags.has("--overlaps")) {
    const overlaps = findOverlaps(ownership, gitTrackedFiles());
    for (const item of overlaps) console.log(`${item.group}: ${item.owners.join(", ")}  ${item.file}`);
    console.log(`겹침 ${overlaps.length}개`);
    process.exit(overlaps.length ? 1 : 0);
  }

  const bundleId = values["--bundle"];
  if (!bundleId) fail("--bundle <ID> 가 필요합니다. 목록은 --list.");
  const bundle = ownership.bundles[bundleId];
  if (!bundle) fail(`모르는 묶음: ${bundleId}. 목록은 --list.`);

  let files;
  let baseLabel;
  if (values["--files"] !== undefined) {
    files = values["--files"].split(",").map((item) => item.trim()).filter(Boolean);
    baseLabel = "--files";
  } else if (values["--files-from"] !== undefined) {
    const source = values["--files-from"] === "-" ? 0 : values["--files-from"];
    files = readFileSync(source, "utf8").split("\n").map((item) => item.trim()).filter(Boolean);
    baseLabel = "--files-from";
  } else {
    baseLabel = values["--base"] ?? ownership.groups[bundle.group]?.baseTag;
    if (!baseLabel) fail(`그룹 ${bundle.group} 의 baseTag 가 없습니다. --base 로 주세요.`);
    if (!refExists(baseLabel)) fail(`기준 ref 가 없습니다: ${baseLabel}. --base <태그|커밋> 로 주세요.`);
    files = changedFiles(baseLabel, !flags.has("--committed-only"));
  }

  const result = checkFiles(ownership, bundleId, files);
  if (flags.has("--json")) console.log(JSON.stringify({ bundle: bundleId, base: baseLabel, ...result }, null, 2));
  else printVerdict(bundleId, ownership, result, baseLabel);
  const failed = result.violations.length > 0 || (flags.has("--strict") && result.warnings.length > 0);
  process.exit(failed ? 1 : 0);
}

main();
