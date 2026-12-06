/**
 * Template cover images. The only values a template thumbnail may carry are
 * paths the app itself serves: server.ts mounts /generated on the storage
 * generatedDir (see lib/generatedMediaAccess.ts), and the client encodes the
 * path as /generated/<seg>/<seg>.png with encodeURIComponent per segment.
 * Everything else — absolute URLs, data: URIs, traversal, double encoding —
 * is rejected so a saved template can never point a cover off the app.
 */

const FORBIDDEN_ENCODED = /%(?:2f|5c)/i;
const FORBIDDEN_DECODED = /[\0\\%]/;
const CONTROL_CHARS = /[\0-\x1f\x7f]/;
const MAX_LENGTH = 512;
const COVER_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp"]);

/**
 * Normalize a stored thumbnail to the app's canonical /generated form, or
 * return null when the value is not a servable generated-media path.
 * Every segment is decoded exactly once and re-encoded, so a stored path is
 * only accepted if it survives one decode round-trip.
 */
export function normalizeTemplateThumbnail(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_LENGTH) return null;
  const prefix = "/generated/";
  if (!value.startsWith(prefix)) return null;
  if (value.includes("?") || value.includes("#")) return null;
  if (value.includes("\\")) return null;

  const rawSegments = value.slice(prefix.length).split("/");
  if (rawSegments.some((segment) => segment.length === 0)) return null;
  if (rawSegments.some((segment) => segment === "." || segment === "..")) return null;
  if (rawSegments.some((segment) => FORBIDDEN_ENCODED.test(segment))) return null;

  let decodedSegments: string[];
  try {
    decodedSegments = rawSegments.map((segment) => decodeURIComponent(segment));
  } catch {
    return null;
  }
  if (decodedSegments.some((segment) => segment === "." || segment === "..")) return null;
  if (decodedSegments.some((segment) => FORBIDDEN_DECODED.test(segment) || CONTROL_CHARS.test(segment))) return null;

  const last = decodedSegments[decodedSegments.length - 1]!;
  const dot = last.lastIndexOf(".");
  if (dot <= 0) return null;
  if (!COVER_EXTENSIONS.has(last.slice(dot).toLowerCase())) return null;

  const normalized = `${prefix}${decodedSegments.map((segment) => encodeURIComponent(segment)).join("/")}`;
  // The limit holds for what is stored too: re-encoding can lengthen a name, and a stored value is normalized again on read.
  return normalized.length > MAX_LENGTH ? null : normalized;
}
