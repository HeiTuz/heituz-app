#!/usr/bin/env node
// e2e·시험이 의존하는 클래스·testid 목록을 재생성하고 기준과 비교한다(계획 v2 1i, 6.3). 기준 fixture: tests/fixtures/contracts/dom-contract.json.
//   node scripts/ui/dom-contract.mjs --check            # 기준과 비교. 깨진 계약(기준에서 앱이 냈고 시험이 아직 쓰는 이름이 사라짐)이 있으면 종료 코드 1
//   node scripts/ui/dom-contract.mjs --write            # 지금 트리로 fixture 를 다시 쓴다(통합자 전용. 묶음은 커밋하지 않는다)
//   node scripts/ui/dom-contract.mjs --who <이름>       # 그 클래스·testid 를 참조하는 시험 파일
//   node scripts/ui/dom-contract.mjs --check --json     # 같은 내용을 JSON 으로
// 클래스를 바꾸는 묶음은: 이 검사가 깨지면 시험(선택자 줄)을 같은 브랜치에서 고쳐서 참조를 없애거나, 이름을 되돌린다(5.1-1, 5.1-7).
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildContract, compareContract, formatFixture } from "./lib/domContract.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const fixturePath = join(root, "tests/fixtures/contracts/dom-contract.json");
const mode = process.argv[2] ?? "--check";
const json = process.argv.includes("--json");

if (mode === "--write") {
  const contract = buildContract(root);
  writeFileSync(fixturePath, formatFixture(contract));
  const provided = (entries) => entries.filter((entry) => entry.provided).length;
  console.log(`fixture 기록: 클래스 ${contract.classes.length}(소스가 냄 ${provided(contract.classes)}), testid ${contract.testids.length}(소스가 냄 ${provided(contract.testids)})`);
} else if (mode === "--who") {
  const name = process.argv[3];
  if (!name) {
    console.error("usage: dom-contract.mjs --who <class or testid>");
    process.exit(2);
  }
  const { references } = buildContract(root);
  const files = [...(references.classes.get(name) ?? []), ...(references.testids.get(name) ?? [])];
  console.log(files.length ? [...new Set(files)].join("\n") : `(참조 없음: ${name})`);
} else if (mode === "--check") {
  const baseline = JSON.parse(readFileSync(fixturePath, "utf8"));
  const current = buildContract(root);
  const result = compareContract(baseline, current);
  if (json) console.log(JSON.stringify(result, null, 2));
  else {
    const show = (label, list) => list.forEach((item) => console.log(`${label}  ${item.kind === "classes" ? "." : "testid:"}${item.name}`));
    show("깨짐   ", result.regressions);
    show("아직 없음", result.unprovided);
    console.log(`깨진 계약 ${result.regressions.length}, 새로 참조하지만 소스에 없음 ${result.unprovided.length}, 참조가 사라짐 ${result.dropped.length}, 새 참조 ${result.added.length}`);
    if (result.regressions.length) console.log("fixture 를 다시 쓰는 것은 통합자 일이다. 고치는 쪽: 시험의 선택자 줄 또는 클래스 이름.");
  }
  process.exit(result.regressions.length ? 1 : 0);
} else {
  console.error("usage: dom-contract.mjs --check | --write | --who <name>");
  process.exit(2);
}
