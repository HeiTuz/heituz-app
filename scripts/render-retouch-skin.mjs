// Renders HeiTuz skin keys on one photo so measure-reference-tone.mjs can score them next to the reference exports.
//   scripts/isolated.sh env IMGGEN2_CHROMIUM=<executable> node scripts/render-retouch-skin.mjs <out> \
//     --original references/retouch-reference/originals/juri-frontal.png --keys acne=100,shine=100[,eyeBrightness=100+irisBrightness=50]
// Each comma-separated item is one render; "+" joins several keys into the same render. Writes <item>.png per item
// (with "+" and "=" kept in the name). Needs `npm run ui:build` first. Nothing leaves loopback.
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createHarness } from "./reference-parity/harness.mjs";

const args = process.argv.slice(2);
const option = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const out = resolve(args[0] ?? "output/retouch-skin");
const sourcePath = resolve(option("--original") ?? "references/retouch-reference/originals/juri-frontal.png");
const items = (option("--keys") ?? "").split(",").filter(Boolean);
if (!items.length) throw new Error("--keys key=value[,key=value...] is required");
await mkdir(out, { recursive: true });

const harness = await createHarness({ sourcePath, kinds: ["face", "pose", "segmentation"] });
try {
  if (!harness.info.faces) throw new Error("no face on the original");
  for (const item of items) {
    const skin = Object.fromEntries(item.split("+").map((pair) => {
      const [key, value] = pair.split("=");
      if (!key || !Number.isFinite(Number(value))) throw new Error(`bad key=value: ${pair}`);
      return [key, Number(value)];
    }));
    await writeFile(join(out, `${item}.png`), await harness.renderPng({ skin }));
  }
  harness.assertLoopbackOnly();
} finally {
  await harness.close();
}
