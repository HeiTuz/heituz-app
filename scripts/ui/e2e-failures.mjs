#!/usr/bin/env node
// studio e2e 러너(scripts/run-studio-e2e.sh --logs <dir>)가 남긴 spec 별 로그에서 통과·실패 수와 실패 목록을 뽑고, 기준 목록과 견줘 "새 실패"를 가른다.
//   node scripts/ui/e2e-failures.mjs <logs 디렉터리> [--baseline <json>] [--out <json>]
// 기준 json 은 {"stable_failed": ["spec.ts › 제목", ...]} 또는 출력 JSON의 failures 배열이나 이름 배열이다.
// 이름은 "spec.ts › 제목"으로 맞춘다(앞의 e2e/ 와 줄:칸, 끝의 걸린 시간은 뗀다). retries 가 0 이라 ✘ 한 줄이 안정적인 실패 한 건이다.
// 출력: out 에 { total, passed, failed, failures[], newFailures[], fixedSinceBaseline[], stillFailing[], specsWithoutSummary[] }. 새 실패가 있으면 종료 코드 1.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export function normalise(name) {
  return name.replace(/^e2e\//, "").replace(/(\.spec\.ts):\d+:\d+/, "$1").replace(/\s+\(\d+(?:\.\d+)?m?s\)\s*$/, "").trim();
}

/** 한 spec 로그의 요약 수와 ✘ 줄. */
export function parseLog(text) {
  const count = (word) => Number(new RegExp(`^\\s+(\\d+) ${word}\\b`, "m").exec(text)?.[1] ?? 0);
  const failures = [...text.matchAll(/^\s+✘\s+\d+\s+(?:\[[^\]]+\]\s+›\s+)?(\S+\.spec\.ts:\d+:\d+ › .*)$/gm)].map((match) => normalise(match[1]));
  const summarised = /^\s+\d+ (passed|failed|flaky|skipped|did not run)\b/m.test(text);
  return { passed: count("passed"), failed: count("failed"), flaky: count("flaky"), skipped: count("skipped"), failures: [...new Set(failures)], summarised };
}

export function summarise(logsDir) {
  const out = { total: 0, passed: 0, failed: 0, failures: [], specsWithoutSummary: [] };
  for (const name of readdirSync(logsDir).filter((file) => file.endsWith(".spec.ts.log") && !file.startsWith("server-")).sort()) {
    const parsed = parseLog(readFileSync(join(logsDir, name), "utf8"));
    if (!parsed.summarised) out.specsWithoutSummary.push(name.replace(/\.log$/, ""));
    out.passed += parsed.passed;
    out.failed += parsed.failed;
    out.total += parsed.passed + parsed.failed + parsed.flaky + parsed.skipped;
    out.failures.push(...parsed.failures);
  }
  return out;
}

export function compare(failures, baseline) {
  const before = new Set(baseline.map(normalise));
  const now = new Set(failures);
  return {
    newFailures: [...now].filter((name) => !before.has(name)).sort(),
    stillFailing: [...now].filter((name) => before.has(name)).sort(),
    fixedSinceBaseline: [...before].filter((name) => !now.has(name)).sort(),
  };
}

function main(argv) {
  const dir = argv[0];
  if (!dir) {
    console.error("usage: e2e-failures.mjs <logs dir> [--baseline <json>] [--out <json>]");
    process.exit(2);
  }
  const flag = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
  const summary = summarise(resolve(dir));
  let result = summary;
  const baselinePath = flag("--baseline");
  if (baselinePath) {
    const raw = JSON.parse(readFileSync(resolve(baselinePath), "utf8"));
    const names = Array.isArray(raw) ? raw : raw.stable_failed ?? raw.run1_failed ?? raw.failures;
    result = { ...summary, baselineFailures: names.length, ...compare(summary.failures, names) };
  }
  const outPath = flag("--out");
  if (outPath) writeFileSync(resolve(outPath), JSON.stringify(result, null, 2) + "\n");
  console.log(`총 ${summary.total}, 통과 ${summary.passed}, 실패 ${summary.failed}${result.newFailures ? `, 새 실패 ${result.newFailures.length}, 기준 대비 고쳐짐 ${result.fixedSinceBaseline.length}` : ""}`);
  if (summary.specsWithoutSummary.length) console.log(`요약이 없는 spec 로그: ${summary.specsWithoutSummary.join(", ")}`);
  for (const name of result.newFailures ?? []) console.log(`새 실패  ${name}`);
  process.exit(result.newFailures?.length || summary.specsWithoutSummary.length ? 1 : 0);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) main(process.argv.slice(2));
