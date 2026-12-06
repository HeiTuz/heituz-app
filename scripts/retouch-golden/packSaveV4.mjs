// 데스크톱 저장 함수로 PNG 기준을 만든다. --check는 새 브라우저에서 같은 파일이 나오는지 확인한다.
import { build } from "../../ui/node_modules/esbuild/lib/main.js";
import { chromium } from "../../ui/node_modules/playwright/index.mjs";
import sharp from "sharp";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sha256 } from "./detectBin.mjs";
import { profileSha256 } from "./renderProfile.mjs";
import { allSaveCasesV4 } from "./saveCasesV4.mjs";

const ROOT = resolve(dirname(), "../..");
const PNG_MODULE = join(ROOT, "ui/src/lib/retouch/png.ts");
const FORMAT = "imggen2.retouchGolden.save.v1";

function dirname() { return fileURLToPath(new URL(".", import.meta.url)); }

function arg(name, fallback) {
  const at = process.argv.indexOf(name);
  return at >= 0 ? resolve(process.argv[at + 1]) : resolve(ROOT, fallback);
}

/** PNG chunk summary: counts per type, plus the full list of the non-IDAT chunks with lengths. */
function pngChunks(bytes) {
  const counts = {}, extra = [];
  let offset = 8;
  while (offset + 8 <= bytes.length) {
    const length = bytes.readUInt32BE(offset), type = bytes.toString("latin1", offset + 4, offset + 8);
    counts[type] = (counts[type] ?? 0) + 1;
    if (type !== "IDAT") extra.push(`${length}:${type}`);
    if (type === "IEND") break;
    offset += 12 + length;
  }
  return { counts, extra };
}

async function colorSpaceOf(bytes) {
  const metadata = await sharp(bytes).metadata();
  return { format: metadata.format, space: metadata.space, hasProfile: metadata.hasProfile ?? false, profileSha256: profileSha256(bytes) };
}

/** The png.ts save path: bundles the real module and encodes one RGBA twice in the page. */
function bundlePngModule() {
  return build({
    stdin: { contents: `export * from ${JSON.stringify(PNG_MODULE)};`, resolveDir: ROOT, loader: "js" },
    bundle: true, format: "iife", globalName: "PAR", write: false,
  }).then((result) => result.outputFiles[0].text);
}

async function openSavePage(bundle) {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.IMGGEN2_CHROMIUM ?? undefined,
    args: ["--disable-background-networking", "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
  try {
    const page = await browser.newPage();
    await page.route(/^https?:/, route => route.abort());
    await page.goto("about:blank");
    await page.addScriptTag({ content: bundle });
    return { browser, page };
  } catch (error) {
    await browser.close();
    throw error;
  }
}

async function webEncodeOnPage(page, rgbaBase64, width, height) {
  return await page.evaluate(async ({ base64, width, height }) => {
    const rgba = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
    const blob = await globalThis.PAR.pixelsToPngBlob({ data: rgba, width, height });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let text = "";
    for (let index = 0; index < bytes.length; index += 0x8000) text += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
    return btoa(text);
  }, { base64: rgbaBase64, width, height });
}

async function encodeAll(cases, bundle) {
  const { browser, page } = await openSavePage(bundle);
  try {
    const runs = [];
    for (const item of cases) {
      const base64 = Buffer.from(item.rgba).toString("base64");
      const web1 = Buffer.from(await webEncodeOnPage(page, base64, item.width, item.height), "base64");
      const web2 = Buffer.from(await webEncodeOnPage(page, base64, item.width, item.height), "base64");
      runs.push({ item, web1, web2 });
    }
    return runs;
  } finally {
    await browser.close();
  }
}

async function main() {
  const out = arg("--out", "output/retouch-golden/save");
  const cases = await allSaveCasesV4();
  const bundle = await bundlePngModule();
  const first = await encodeAll(cases, bundle);
  const second = process.argv.includes("--check") ? await encodeAll(cases, bundle) : null;
  const records = [];
  mkdirSync(join(out, "rgba"), { recursive: true });
  mkdirSync(join(out, "web"), { recursive: true });
  for (const [index, { item, web1, web2 }] of first.entries()) {
    if (!web1.equals(web2) || (second && !web1.equals(second[index].web1))) {
      throw new Error(item.id + " 저장 결과가 실행마다 다릅니다");
    }
    const web = { bytes: web1.length, sha256: sha256(web1), reencodeEqual: true,
      chunks: pngChunks(web1), colorSpace: await colorSpaceOf(web1) };
    records.push({ id: item.id, width: item.width, height: item.height, source: item.source ?? null,
      rgbaSha256: sha256(item.rgba), web });
    writeFileSync(join(out, "rgba", item.id + ".rgba8.bin"), item.rgba);
    writeFileSync(join(out, "web", item.id + ".save.png"), web1);
  }
  const manifest = { format: FORMAT, webEncoder: "pixelsToPngBlob", cases: records };
  writeFileSync(join(out, "cases.json"), JSON.stringify(manifest, null, 2) + "\n");
  console.log("데스크톱 저장 기준", records.length);
}

await main();
