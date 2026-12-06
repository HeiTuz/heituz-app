// 개편 병렬 작업의 소유 경로 판정(계획 v2 5.2~5.5). 데이터는 scripts/ui/ownership.json 이고, 이 파일은 순수 함수만 둔다.
// 경로는 모두 레포 루트 기준 슬래시 경로다. glob 은 `**`(디렉터리를 넘음), `*`·`?`(디렉터리를 안 넘음), `{a,b}`(대안, 중첩 가능)만 쓴다.
import { readFileSync } from "node:fs";

/** `{a,b}` 를 바깥쪽부터 풀어 패턴 목록으로 만든다. 중괄호가 없으면 자기 자신 하나다. */
export function expandBraces(pattern) {
  const open = pattern.indexOf("{");
  if (open < 0) return [pattern];
  let depth = 0;
  let close = -1;
  const cuts = [];
  for (let at = open; at < pattern.length; at += 1) {
    const ch = pattern[at];
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        close = at;
        break;
      }
    } else if (ch === "," && depth === 1) cuts.push(at);
  }
  if (close < 0) throw new Error(`unbalanced brace in glob: ${pattern}`);
  const head = pattern.slice(0, open);
  const tail = pattern.slice(close + 1);
  const bounds = [open, ...cuts, close];
  const out = [];
  for (let i = 0; i < bounds.length - 1; i += 1) {
    for (const alt of expandBraces(pattern.slice(bounds[i] + 1, bounds[i + 1]))) {
      for (const rest of expandBraces(head + alt + tail)) out.push(rest);
    }
  }
  return out;
}

/** 중괄호가 없는 glob 한 개를 정규식으로 만든다. */
export function globToRegExp(glob) {
  let source = "";
  for (let at = 0; at < glob.length; at += 1) {
    const ch = glob[at];
    if (ch === "*") {
      if (glob[at + 1] === "*") {
        at += 1;
        if (glob[at + 1] === "/") {
          at += 1;
          source += "(?:.*/)?";
        } else source += ".*";
      } else source += "[^/]*";
    } else if (ch === "?") source += "[^/]";
    else source += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${source}$`);
}

/** 패턴 목록을 받아 경로가 하나라도 맞는지 답하는 함수를 돌려준다. */
export function compile(patterns) {
  const regexes = patterns.flatMap((pattern) => expandBraces(pattern)).map(globToRegExp);
  return (path) => regexes.some((regex) => regex.test(path));
}

export function loadOwnership(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

/**
 * 묶음마다 owns·except 를 컴파일해 둔다. perBundle 의 {id} 는 묶음 id 로 바꿔 owns 에 더한다.
 * grants(ownership.json 의 최상위 grants: { 묶음: [패턴] }) 는 소유가 아니라 허락이다. 그 경로를 바꿔도 ok 지만 ownersOf·findOverlaps·shardOf 는
 * 보지 않는다. 비 P4 묶음이 새 CSS 의 radius·gradient 행을 통합자(F)나 P4 묶음의 샤드 파일에 넣을 때 쓴다(같은 파일을 여러 레인이 허락받아도 겹침이 아니다).
 */
export function buildIndex(ownership) {
  const index = new Map();
  for (const [id, bundle] of Object.entries(ownership.bundles)) {
    const perBundle = (ownership.perBundle ?? []).map((pattern) => pattern.replaceAll("{id}", id));
    index.set(id, {
      id,
      bundle,
      owns: compile([...bundle.owns, ...perBundle]),
      except: compile(bundle.except ?? []),
      grants: compile(ownership.grants?.[id] ?? []),
    });
  }
  return index;
}

export function owns(entry, path) {
  return entry.owns(path) && !entry.except(path);
}

export function ownersOf(index, path) {
  return [...index.values()].filter((entry) => owns(entry, path)).map((entry) => entry.id);
}

const isIntegrator = (id) => id === "F1" || id === "F2";

/**
 * 한 파일을 묶음 `bundleId` 가 바꿨을 때의 판정.
 *   ok        소유 경로 안이다.
 *   warn      시험·e2e 파일인데(hardPatterns 제외: 계약 샤드·e2e 공용 헬퍼) 남이 갖고 있거나 아무도 안 갖고 있다. 5.1 규칙 7·11: 선택자 줄만 고치고 handoff 에 적는다.
 *   violation 시험이 아닌 파일을 남(통합자 포함)이 갖고 있거나 아무도 안 갖는다. 통합자가 갖는 시험 파일도 위반이다.
 */
export function classifyFile(ownership, index, bundleId, path) {
  const mine = index.get(bundleId);
  if (!mine) throw new Error(`unknown bundle: ${bundleId}`);
  if (owns(mine, path) || mine.grants(path)) return { file: path, kind: "ok", owners: [bundleId] };
  const owners = ownersOf(index, path);
  const isTest = compile(ownership.testPatterns ?? [])(path) && !compile(ownership.hardPatterns ?? [])(path);
  const integrators = owners.filter(isIntegrator);
  if (compile(ownership.protectedFromBundles ?? [])(path) && !isIntegrator(bundleId)) {
    return { file: path, kind: "violation", owners, reason: "보호 파일(5.1-5): 통합자 단독" };
  }
  if (owners.length === 0) {
    return isTest
      ? { file: path, kind: "warn", owners, reason: "주인 없는 시험 파일: handoff 에 적는다" }
      : { file: path, kind: "violation", owners, reason: "아무 묶음도 소유하지 않은 경로" };
  }
  if (integrators.length > 0) return { file: path, kind: "violation", owners, reason: `통합자(${integrators.join(", ")}) 소유` };
  if (isTest) return { file: path, kind: "warn", owners, reason: `다른 묶음(${owners.join(", ")}) 소유 시험 파일: 선택자 줄만, handoff 에 적는다` };
  return { file: path, kind: "violation", owners, reason: `다른 묶음(${owners.join(", ")}) 소유` };
}

export function checkFiles(ownership, bundleId, files) {
  const index = buildIndex(ownership);
  const result = { ok: [], warnings: [], violations: [] };
  for (const file of [...new Set(files)].sort()) {
    const verdict = classifyFile(ownership, index, bundleId, file);
    if (verdict.kind === "ok") result.ok.push(verdict);
    else if (verdict.kind === "warn") result.warnings.push(verdict);
    else result.violations.push(verdict);
  }
  return result;
}

/**
 * 소유가 겹치는 파일. 같은 group 안에서 둘 이상이 가진 파일, 그리고 P4 묶음이 통합자(F1·F2)와 함께 가진 파일(B0 같은 F1 레인은 제외)을 찾는다.
 * 병합 순서가 다른 group 끼리는 겹쳐도 된다(P3-C 와 B3a 가 같은 파일을 차례로 가진다).
 */
export function findOverlaps(ownership, files) {
  const index = buildIndex(ownership);
  const found = [];
  for (const file of [...new Set(files)].sort()) {
    const owners = ownersOf(index, file);
    if (owners.length < 2) continue;
    const byGroup = new Map();
    for (const id of owners) {
      const group = index.get(id).bundle.group;
      byGroup.set(group, [...(byGroup.get(group) ?? []), id]);
    }
    for (const [group, ids] of byGroup) if (ids.length > 1) found.push({ file, group, owners: ids });
    const integrator = owners.filter(isIntegrator);
    const bundles = owners.filter((id) => !isIntegrator(id) && index.get(id).bundle.group.startsWith("P4") && index.get(id).bundle.lane !== "F1");
    if (integrator.length > 0 && bundles.length > 0) found.push({ file, group: "P4 vs F", owners: [...bundles, ...integrator] });
  }
  return found;
}

/**
 * 매니페스트 샤드 이름. P4 묶음이 소유한 CSS 는 그 묶음 id 이고, 아무 P4 묶음도 안 갖는 파일은 ownership.shardFallback("F")이다.
 * 같은 파일을 두 P4 묶음이 가지면 ownership.json 의 선언 순서가 앞선 쪽이다.
 */
export function shardOf(ownership, index, file) {
  for (const entry of index.values()) {
    if (!entry.bundle.group.startsWith("P4")) continue;
    if (owns(entry, file)) return entry.id;
  }
  return ownership.shardFallback ?? "F";
}
