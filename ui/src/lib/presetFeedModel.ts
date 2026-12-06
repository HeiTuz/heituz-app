/** Pure helpers of the preset feed screens: what size a preset asks the GPT lane for, and how its date reads. */
import { PRESET_FEED_BEST, PRESET_FEED_CATEGORIES, type PresetFeedItemView } from "../../../shared/preset/feedTypes";

/** Translation belongs to the UI; the feed retains its original family and prompt. */
export function feedGroupLabel(preset: Pick<PresetFeedItemView, "group" | "family">, translate: (key: string) => string): string {
  return preset.group ? translate(`presets.groups.${preset.group}`) : preset.family;
}

export function feedFilterLabel(family: string, translate: (key: string) => string): string {
  return family === PRESET_FEED_BEST || (PRESET_FEED_CATEGORIES as readonly string[]).includes(family) ? translate(`presets.groups.${family}`) : family;
}

/** Sizes the create form lists for the GPT lane, by their ratio; a preset asks for the one its ratio is within 2% of. */
const LISTED_SIZES: ReadonlyArray<readonly [number, number, string]> = [
  [1, 1, "1024x1024"], [3, 2, "1536x1024"], [2, 3, "1024x1536"], [4, 3, "1360x1024"],
  [3, 4, "1024x1360"], [4, 5, "1024x1280"], [16, 9, "1824x1024"], [9, 16, "1024x1824"],
];
const RATIO_TOLERANCE = 0.02;
// The GPT lane's custom-size limits (gpt-image-2), as lib/size.ts has them (IMAGE_SIZE_STEP, IMAGE_SIZE_MAX_RATIO and the 1024 minimum
// side; at that ratio the long side stays under IMAGE_SIZE_MAX_EDGE 3840 and the pixel count under 8,294,400). They are repeated here
// because that module pulls in the i18n (a Vite-only import) and this one has to stay pure.
const MIN_SIDE = 1024;
const IMAGE_SIZE_MAX_RATIO = 3;
const IMAGE_SIZE_STEP = 16;

/**
 * The `WxH` size a `W:H` ratio asks of the GPT lane: a listed size when the ratio is one of them (within 2%), otherwise a custom
 * size with the short side 1024 and the long side a multiple of 16. A ratio wider than the lane's 3:1 limit becomes the closest
 * supported one, 3:1 (3072x1024 or 1024x3072). Null only when there is no readable ratio; the form then keeps its size.
 */
export function sizeForAspect(aspect: string | null): string | null {
  const match = aspect === null ? null : /^(\d{1,2}):(\d{1,2})$/.exec(aspect);
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (width < 1 || height < 1) return null;
  const ratio = width / height;
  const listed = LISTED_SIZES.find(([w, h]) => Math.abs(w / h - ratio) / ratio <= RATIO_TOLERANCE);
  if (listed) return listed[2];
  const wide = Math.min(Math.max(ratio, 1 / ratio), IMAGE_SIZE_MAX_RATIO);
  const long = Math.round((MIN_SIDE * wide) / IMAGE_SIZE_STEP) * IMAGE_SIZE_STEP;
  return ratio >= 1 ? `${long}x${MIN_SIDE}` : `${MIN_SIDE}x${long}`;
}

/** `2026-10-13` as a short date in the app's language (month and day), without a time zone shifting it. */
export function formatFeedDate(date: string, locale: string): string {
  const [year, month, day] = date.split("-").map(Number);
  if (!year || !month || !day) return date;
  return new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(year, month - 1, day)));
}
