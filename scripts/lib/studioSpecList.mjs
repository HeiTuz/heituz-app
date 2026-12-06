// studio e2e 러너(scripts/run-studio-e2e.sh)가 돌릴 spec 목록을 만든다.
// ui/playwright.studio.config.ts 의 testMatch 에는 이름과 glob("flow-*.spec.ts")이 섞여 있다. Playwright 는 glob 을 알지만 러너는 spec 을
// 하나씩 새 서버로 돌려야 하므로 먼저 실제 파일로 펼친다. 펼치지 않으면 glob 문자열이 그대로 필터로 넘어가 "No tests found"가 난다.
//   node scripts/lib/studioSpecList.mjs --config ui/playwright.studio.config.ts [--dir ui/e2e]
import { readFileSync, readdirSync } from "node:fs";
import { basename, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * testMatch 의 문자열 항목(배열이든 `testMatch: "a.spec.ts"` 한 줄이든, 여러 줄·주석이 섞여도)을 순서대로 돌려준다. 없으면 빈 목록이다.
 */
export function parseTestMatch(configText) {
  const array = /testMatch\s*:\s*\[([^\]]*)\]/.exec(configText)?.[1];
  const single = array === undefined ? /testMatch\s*:\s*("[^"]+"|'[^']+')/.exec(configText)?.[1] : undefined;
  const body = array ?? single;
  if (body === undefined) return [];
  const withoutComments = body.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
  return [...withoutComments.matchAll(/"([^"]+)"|'([^']+)'/g)].map((match) => match[1] ?? match[2]);
}

/** `*` 와 `?` 만 쓰는 파일 이름 glob. 경로 구분자는 넘지 않는다. */
export function globToRegExp(pattern) {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]");
  return new RegExp(`^${escaped}$`);
}

export function isGlob(pattern) {
  return /[*?]/.test(pattern);
}

/**
 * patterns 를 files(testDir 안의 파일 이름) 로 펼친다. 이름 항목은 그대로 둔다(없는 파일이면 Playwright 가 "No tests found"로
 * 알려 주므로 설정 오류가 숨지 않는다). glob 은 파일 이름 순으로 펼치고, 하나도 안 맞으면 empty 에 기록하고 건너뛴다.
 * 같은 spec 은 한 번만 나온다.
 */
export function expandSpecs(patterns, files) {
  const out = [];
  const seen = new Set();
  const empty = [];
  const add = (spec) => {
    if (seen.has(spec)) return;
    seen.add(spec);
    out.push(spec);
  };
  for (const pattern of patterns) {
    if (!isGlob(pattern)) {
      add(pattern);
      continue;
    }
    const matcher = globToRegExp(pattern);
    const hits = files.filter((file) => matcher.test(file)).sort();
    if (hits.length === 0) empty.push(pattern);
    for (const hit of hits) add(hit);
  }
  return { specs: out, empty };
}

export function listSpecs(configPath, testDir) {
  const patterns = parseTestMatch(readFileSync(configPath, "utf8"));
  const files = readdirSync(testDir).filter((name) => name.endsWith(".spec.ts"));
  return { patterns, ...expandSpecs(patterns, files) };
}

function main(argv) {
  const get = (flag) => {
    const at = argv.indexOf(flag);
    return at < 0 ? undefined : argv[at + 1];
  };
  const config = get("--config");
  if (!config) {
    console.error("usage: studioSpecList.mjs --config <playwright config> [--dir <testDir>]");
    process.exit(2);
  }
  const dir = get("--dir") ?? resolve(config, "..", "e2e");
  const { specs, empty } = listSpecs(config, dir);
  for (const pattern of empty) console.error(`note: ${basename(config)} testMatch "${pattern}" matches no spec yet; skipped`);
  if (specs.length === 0) {
    console.error(`no spec found for ${config}`);
    process.exit(1);
  }
  process.stdout.write(specs.join("\n") + "\n");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main(process.argv.slice(2));
