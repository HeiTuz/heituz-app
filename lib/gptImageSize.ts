// lib/gptImageSize.ts — the output sizes the GPT image models take, checked before any upstream call.
//
// Conditions come from OpenAI's public image reference (Context7, 2026-10-14): `gpt-image-2` and
// its snapshots take "auto", the three standard sizes, or any WIDTHxHEIGHT whose sides are both
// divisible by 16 with an aspect ratio between 1:3 and 3:1; the largest supported resolution is
// 3840x2160. The same text adds that a size "must also satisfy the model's current pixel and edge
// limits" without printing them. The lower bound of 655,360 total pixels is not in that text; it is
// the value the create form already enforces (ui/src/lib/size.ts IMAGE_SIZE_MIN_PIXELS), kept here
// so the server and the form agree. tests/gpt-image-size.test.ts pins the two copies together.
//
// The idea (check the size before spending a request) follows nexu-io/codex-slides'
// computeGptImageSize; the code is independent.

export const GPT_IMAGE_SIDE_STEP = 16;
export const GPT_IMAGE_MAX_EDGE = 3840;
export const GPT_IMAGE_MIN_PIXELS = 655_360;
/** 3840x2160, the documented largest resolution. */
export const GPT_IMAGE_MAX_PIXELS = 3840 * 2160;
export const GPT_IMAGE_MAX_RATIO = 3;

const SIZE_PATTERN = /^(\d{1,5})x(\d{1,5})$/i;

/** Why `size` is not a size the GPT image models take, or null when it is (or when none was asked for). */
export function gptImageSizeProblem(size: unknown): string | null {
  if (typeof size !== "string" || size.trim() === "") return null;
  // Matched untrimmed: resolveProviderOptions sends the size as given, so what is checked is what goes upstream.
  if (size.toLowerCase() === "auto") return null;
  const match = SIZE_PATTERN.exec(size);
  if (!match) return `Size must be "auto" or WIDTHxHEIGHT, got "${size}".`;
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (width % GPT_IMAGE_SIDE_STEP !== 0 || height % GPT_IMAGE_SIDE_STEP !== 0 || width === 0 || height === 0) {
    return `Width and height must both be multiples of ${GPT_IMAGE_SIDE_STEP}, got ${width}x${height}.`;
  }
  if (Math.max(width, height) > GPT_IMAGE_MAX_EDGE) {
    return `The longest side may not exceed ${GPT_IMAGE_MAX_EDGE}px, got ${width}x${height}.`;
  }
  if (width * height > GPT_IMAGE_MAX_PIXELS || width * height < GPT_IMAGE_MIN_PIXELS) {
    return `The image must have ${GPT_IMAGE_MIN_PIXELS} to ${GPT_IMAGE_MAX_PIXELS} pixels in total, got ${width}x${height}.`;
  }
  if (Math.max(width, height) > GPT_IMAGE_MAX_RATIO * Math.min(width, height)) {
    return `The aspect ratio must be between 1:${GPT_IMAGE_MAX_RATIO} and ${GPT_IMAGE_MAX_RATIO}:1, got ${width}x${height}.`;
  }
  return null;
}
