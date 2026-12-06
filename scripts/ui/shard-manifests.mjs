#!/usr/bin/env node
// radius·gradient 계약 매니페스트를 묶음별 샤드로 나누고 지킨다(계획 v2 1i, 6.2). 한 묶음의 CSS 행은 그 묶음 샤드에만 있어서 병렬 작업이 같은 줄을 건드리지 않는다.
//   node scripts/ui/shard-manifests.mjs --check   # 모든 행이 자기 파일의 소유 묶음 샤드에 있는지, 옛 단일 파일이 없는지 본다(종료 코드 1이면 어긋남)
//   node scripts/ui/shard-manifests.mjs --counts  # 매니페스트·샤드별 행 수(병합 큐 F2 가 병합 전후로 찍어 묶음의 handoff 표와 대조한다. 총합 고정 단언은 샤딩으로 없앴다)
//   node scripts/ui/shard-manifests.mjs --write   # 지금 샤드(와 옛 단일 radius 파일)를 모아 scripts/ui/ownership.json 기준으로 다시 나눈다(통합자 전용)
// 샤드 이름은 shardOf(ownership.json): P4 묶음이 소유한 CSS 는 그 묶음 id, 나머지는 F. 행 순서는 샤드 안에서 그대로 둔다.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildIndex, loadOwnership, shardOf } from "./lib/ownership.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const contracts = join(repoRoot, "tests/fixtures/contracts");
const LEGACY_RADIUS = join(contracts, "radius-scale.manifest.json");

/** 두 매니페스트의 다른 점: 행이 가리키는 파일의 레포 경로(gradient 행은 ui/src 기준). */
export const MANIFESTS = [
  { name: "radius-scale", dir: join(contracts, "radius-scale"), repoPath: (row) => row.file },
  { name: "gradient-manifest", dir: join(contracts, "gradient-manifest"), repoPath: (row) => `ui/src/${row.file}` },
];

export function readShards(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => ({ shard: name.slice(0, -5), rows: JSON.parse(readFileSync(join(dir, name), "utf8")) }));
}

function allRows(manifest) {
  const rows = readShards(manifest.dir).flatMap((entry) => entry.rows.map((row) => ({ row, shard: entry.shard })));
  if (manifest.name === "radius-scale" && existsSync(LEGACY_RADIUS)) {
    rows.unshift(...JSON.parse(readFileSync(LEGACY_RADIUS, "utf8")).map((row) => ({ row, shard: "(legacy)" })));
  }
  return rows;
}

/** 어긋난 행 목록: { manifest, file, shard, expected }. */
export function misplaced(ownership) {
  const index = buildIndex(ownership);
  const problems = [];
  for (const manifest of MANIFESTS) {
    for (const { row, shard } of allRows(manifest)) {
      const expected = shardOf(ownership, index, manifest.repoPath(row));
      if (shard !== expected) problems.push({ manifest: manifest.name, file: row.file, shard, expected });
    }
  }
  return problems;
}

function write(ownership) {
  const index = buildIndex(ownership);
  for (const manifest of MANIFESTS) {
    const rows = allRows(manifest);
    const shards = new Map();
    for (const { row } of rows) {
      const id = shardOf(ownership, index, manifest.repoPath(row));
      shards.set(id, [...(shards.get(id) ?? []), row]);
    }
    rmSync(manifest.dir, { recursive: true, force: true });
    mkdirSync(manifest.dir, { recursive: true });
    for (const [id, list] of [...shards].sort(([a], [b]) => a.localeCompare(b))) {
      writeFileSync(join(manifest.dir, `${id}.json`), JSON.stringify(list, null, 2) + "\n");
    }
    console.log(`${manifest.name}: ${rows.length} rows -> ${[...shards].map(([id, list]) => `${id}:${list.length}`).join(" ")}`);
  }
  rmSync(LEGACY_RADIUS, { force: true });
}

const mode = process.argv[2];
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const ownership = loadOwnership(join(repoRoot, "scripts/ui/ownership.json"));
  if (mode === "--write") write(ownership);
  else if (mode === "--counts") {
    for (const manifest of MANIFESTS) for (const { shard, rows } of readShards(manifest.dir)) console.log(`${manifest.name}\t${shard}\t${rows.length}`);
  } else if (mode === "--check") {
    const problems = misplaced(ownership);
    for (const item of problems) console.log(`${item.manifest}: ${item.file} 은 샤드 ${item.expected} 에 있어야 한다(지금 ${item.shard})`);
    if (existsSync(LEGACY_RADIUS)) console.log("옛 단일 radius 매니페스트가 남아 있다");
    console.log(problems.length ? `어긋남 ${problems.length}개` : "샤드 배치 정상");
    process.exit(problems.length || existsSync(LEGACY_RADIUS) ? 1 : 0);
  } else {
    console.error("usage: shard-manifests.mjs --check | --counts | --write");
    process.exit(2);
  }
}
