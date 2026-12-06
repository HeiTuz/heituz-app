import { GEMINI_RATIO_TO_SIZE } from "../../../../shared/geminiImageSizes";

/** The Gemini API lane's ratio and resolution lists, and the two lookups between a pixel size and them (GenerationControlsPanel draws the controls). */

export const GEMINI_ASPECT_RATIOS = [
  { value: "1:1", label: "1:1" },
  { value: "2:3", label: "2:3" },
  { value: "3:2", label: "3:2" },
  { value: "3:4", label: "3:4" },
  { value: "4:3", label: "4:3" },
  { value: "4:5", label: "4:5" },
  { value: "5:4", label: "5:4" },
  { value: "9:16", label: "9:16" },
  { value: "16:9", label: "16:9" },
  { value: "21:9", label: "21:9" },
];

export const GEMINI_RESOLUTIONS = [
  { value: "512", label: "512px" },
  { value: "1K", label: "1K" },
  { value: "2K", label: "2K" },
  { value: "4K", label: "4K" },
];

export function parseCurrentGeminiSettings(size: string): { ratio: string; res: string } | null {
  for (const [ratio, resMap] of Object.entries(GEMINI_RATIO_TO_SIZE)) {
    for (const [res, sizeStr] of Object.entries(resMap)) {
      if (sizeStr === size) return { ratio, res };
    }
  }
  return null;
}

// Mirrors the server-side mapping in lib/providers/adapters/geminiOperations.ts
// so the custom-size preview shows what the API will actually receive.
export function nearestGeminiParams(w: number, h: number): { ratio: string; res: string } {
  const matched = parseCurrentGeminiSettings(`${w}x${h}`);
  if (matched) return matched;
  const ratio = w / h;
  let bestLabel = "1:1";
  let bestDist = Infinity;
  // Extended ratios match the server map in lib/geminiApiImageAdapter.ts,
  // which accepts more than the 10 grid presets.
  const labels = [...Object.keys(GEMINI_RATIO_TO_SIZE), "1:8", "8:1", "1:4", "4:1"];
  for (const label of labels) {
    const [rw, rh] = label.split(":").map(Number);
    const dist = Math.abs(ratio - rw / rh);
    if (dist < bestDist) { bestDist = dist; bestLabel = label; }
  }
  const maxDim = Math.max(w, h);
  const res = maxDim <= 512 ? "512" : maxDim <= 1024 ? "1K" : maxDim <= 2048 ? "2K" : "4K";
  return { ratio: bestLabel, res };
}
