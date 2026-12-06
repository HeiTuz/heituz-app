import { isLiveProbe } from "../../liveProbe.js";
export function classicOutputOptions(body: Record<string, unknown>): { outputFormat?: string; outputCompression?: number; partialImages?: number } {
  const outputFormat = typeof body.format === "string" && ["png", "jpeg", "webp"].includes(body.format) ? body.format : undefined;
  const value = body.outputCompression;
  if (value !== undefined && (typeof value !== "number" || !Number.isInteger(value) || (!isLiveProbe() && (value < 0 || value > 100)))) {
    throw Object.assign(new Error("출력 압축은 0~100 정수여야 합니다."), { code: "INVALID_OUTPUT_COMPRESSION", status: 400, outcome: "failed" });
  }
  const partial = body.partialImages;
  if (partial !== undefined && (typeof partial !== "number" || !Number.isInteger(partial) || (!isLiveProbe() && (partial < 0 || partial > 3)))) {
    throw Object.assign(new Error("부분 미리보기 수는 0~3 정수여야 합니다."), { code: "INVALID_PARTIAL_IMAGES", status: 400, outcome: "failed" });
  }
  return { ...(outputFormat ? { outputFormat } : {}), ...(typeof value === "number" ? { outputCompression: value } : {}), ...(typeof partial === "number" ? { partialImages: partial } : {}) };
}
