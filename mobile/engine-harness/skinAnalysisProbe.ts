import { Directory, File } from "expo-file-system";
import { sha256 } from "js-sha256";
import { analyzeSkin } from "../modules/render/skinAnalysis";
import { inputFile, writePixels } from "./renderFiles";

export interface AnalysisCase {
  id: string;
  detectionPath: string;
  rawPath: string;
  width: number;
  height: number;
  selected: number;
  scope: "face" | "all";
}

export async function drawAnalysisCase(sample: AnalysisCase, output: Directory) {
  const detection = inputFile(sample.detectionPath).bytesSync();
  const raw = inputFile(sample.rawPath).bytesSync();
  const started = performance.now();
  const result = await analyzeSkin(detection, raw, sample.width, sample.height, sample.selected, sample.scope);
  const elapsedMs = performance.now() - started;
  const { mask, mask2, mask3, mean, circleRatio, faceWidth, mouthOpen } = result;
  const hashes = { mask: sha256(mask), mask2: sha256(mask2), mask3: sha256(mask3) };
  const report = { id: sample.id, selected: sample.selected, scope: sample.scope, elapsedMs,
    mean, circleRatio, faceWidth, mouthOpen, hashes };
  new File(output, sample.id + ".analysis.json").writeSync(JSON.stringify(report));
  const preview = mask.slice();
  for (let i = 0; i < preview.length; i += 4) {
    preview[i + 1] = preview[i];
    preview[i + 2] = preview[i];
    preview[i + 3] = 255;
  }
  writePixels(new File(output, sample.id + ".render.png"), preview, sample.width, sample.height);
}
