/**
 * Seedream 5.5 ran on the KIE lane until 2026-11-13 and runs on the fal lane now. A node saved in between names the
 * KIE model, and the KIE lane no longer has it. A graph carrying such a node is moved onto the fal model when it is read, once and the same way
 * everywhere it is read: a saved session, a template, the graph a run is planned from. Nothing in a saved file has to be rewritten by hand, and a graph
 * that is already on fal comes through as the same object.
 *
 * What does not carry over, because fal's endpoint has no counterpart: the `auto` ratio (it followed the first picture; fal asks for a ratio, so the
 * node starts at 1:1), the background pick. The 1.5K tier carries over: Seedream 5.5 on fal has a 1.5K tier of its own.
 */
export const LEGACY_KIE_SEEDREAM_MODEL = "seedream/5-5-text-to-image";
export const FAL_SEEDREAM55_NODE_MODEL = "seedream-5-5";

const KIE_SEEDREAM_SIZE = /^(?:kie|kie-seedream):(auto|[1-9]\d{0,3}:[1-9]\d{0,3}):(1K|1\.5K|2K|4K)(?::(?:auto|opaque|transparent))?$/;
/** The ratios the KIE Seedream task offered; every one is in the fal table of the same model. */
const KIE_SEEDREAM_RATIOS: ReadonlySet<string> = new Set(["1:1", "4:3", "3:4", "16:9", "9:16", "2:3", "3:2", "21:9"]);

/** `fal:<ratio>:<tier>` for a size of the KIE Seedream lane, or null when the string is not one. */
export function falSizeOfLegacyKieSeedream(size: unknown): string | null {
  if (typeof size !== "string") return null;
  const match = KIE_SEEDREAM_SIZE.exec(size);
  if (!match) return null;
  const ratio = KIE_SEEDREAM_RATIOS.has(match[1]!) ? match[1]! : "1:1";
  return `fal:${ratio}:${match[2] === "2K" || match[2] === "4K" ? "2K" : match[2]}`;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Whether node data names the retired KIE model. A node made on the KIE lane usually stores no provider (the inspector writes the lane only when the
 * node leaves the app's own), and this model id existed on KIE alone, so a missing or empty provider means the same as `kie`. A node that names another
 * lane with this id is not one the KIE lane ever made and is left as it is.
 */
export function isLegacyKieSeedreamData(data: unknown): boolean {
  return isRecord(data) && data.model === LEGACY_KIE_SEEDREAM_MODEL && (data.provider === "kie" || data.provider == null || data.provider === "");
}

/** The fal size a KIE-spelled size becomes, `fal:1:1:1K` for one that has no counterpart (an `auto` ratio the parser does not read); null for a size that is not KIE's. */
function movedSize(size: unknown): string | null {
  const parsed = falSizeOfLegacyKieSeedream(size);
  if (parsed !== null) return parsed;
  return typeof size === "string" && (size === "auto" || size.startsWith("kie")) ? "fal:1:1:1K" : null;
}

/** The same data with the fal model, or the very same object when it is not the KIE Seedream's. */
export function migrateLegacyKieSeedreamData<T extends Readonly<Record<string, unknown>> | undefined>(data: T): T {
  if (!isLegacyKieSeedreamData(data)) return data;
  const source = data as Readonly<Record<string, unknown>>;
  const moved: Record<string, unknown> = { ...source, provider: "fal", model: FAL_SEEDREAM55_NODE_MODEL };
  const size = movedSize(source.size);
  if (size !== null) moved.size = size;
  const draft = source.workflowDraft;
  if (isRecord(draft) && isRecord(draft.requestOptions)) {
    const options: Record<string, unknown> = { ...draft.requestOptions };
    const draftSize = movedSize(options.size);
    if (draftSize !== null) options.size = draftSize;
    moved.workflowDraft = { ...draft, requestOptions: options };
  }
  return moved as T;
}
