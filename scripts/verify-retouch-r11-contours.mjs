import { readFile, writeFile } from "node:fs/promises";
import { normalizeFace } from "../ui/src/lib/retouch/faceKeys.ts";
import { composeWarp } from "../ui/src/lib/retouch/warpMap.ts";
import { DEFAULT_BODY } from "../ui/src/lib/retouch/bodyWarp.ts";
import { forwardLandmark } from "../ui/src/lib/retouch/landmarkWarp.ts";

const [output, ...files] = process.argv.slice(2);
if (!output || !files.length) throw new Error("output and detection JSON paths required");
const reports = [];
for (const path of files) {
  const d = JSON.parse(await readFile(path, "utf8"));
  d.segmentation.classes = d.segmentation.classes.map((a) => new Float32Array(a));
  const p = d.faces[0], mask = d.segmentation;
  const cx = (p[234].x + p[454].x) / 2, fw = Math.hypot((p[454].x - p[234].x) * d.original.width, (p[454].y - p[234].y) * d.original.height);
  const rows = [{ name: "head", y: (p[10].y + p[152].y) / 2, classes: [1, 3] }, { name: "neck", y: p[152].y + fw * 0.22 / d.original.height, classes: [2, 3] }];
  for (const row of rows) {
    const y = Math.max(0, Math.min(mask.height - 1, Math.floor(row.y * mask.height)));
    const xs = [];
    for (let x = 0; x < mask.width; x++) {
      if (Math.abs((x + 0.5) / mask.width - cx) * d.original.width > fw * 0.85) continue;
      if (Math.max(...row.classes.map((k) => mask.classes[k][y * mask.width + x])) > 0.5) xs.push(x);
    }
    if (xs.length < 2) continue;
    const a = { x: xs[0] / mask.width, y: (y + 0.5) / mask.height, z: 0 };
    const b = { x: (xs.at(-1) + 1) / mask.width, y: a.y, z: 0 };
    for (const key of row.name === "head" ? ["headZoom"] : ["neckLeft", "neckRight"]) for (const value of [-100, 100]) {
      const map = composeWarp(DEFAULT_BODY, normalizeFace({ values: { [key]: value } }), d);
      const aa = forwardLandmark(a, map), bb = forwardLandmark(b, map);
      const delta = ((bb.x - aa.x) - (b.x - a.x)) * d.original.width;
      reports.push({ path, key, value, row: row.y, originalWidth: (b.x - a.x) * d.original.width,
        leftDx: (aa.x - a.x) * d.original.width, rightDx: (bb.x - b.x) * d.original.width, widthDelta: delta, percentFaceWidth: delta / fw * 100 });
    }
  }
}
await writeFile(output, JSON.stringify(reports, null, 2));
console.log(JSON.stringify(reports));
