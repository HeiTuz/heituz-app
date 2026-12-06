/**
 * The reference paths of an element node that reads its images directly from the generated
 * library (elementId null, missing false, referencePaths string[]) instead of naming a stored
 * element asset. One contract for the canvas, the server and (later) the cloud worker:
 * 1..6 paths relative to the generated directory, in the order the user chose them.
 *
 * Anything else - not an array, empty, more than the cap, a non-string item, an absolute path,
 * a segment that leaves the library (".." or "."), a backslash, a URL or query/hash, a NUL
 * byte, a file that is not png/jpg/jpeg/webp - is refused as a whole (null), never repaired.
 * A valid list keeps its order and drops duplicate files.
 */

const MAX_REFERENCE_PATHS = 6;

const REFERENCE_IMAGE_EXT = /\.(png|jpe?g|webp)$/i;

function isValidReferencePath(value: string): boolean {
  if (value.includes("\0")) return false;
  if (value.includes("\\")) return false;
  if (value.includes("?") || value.includes("#")) return false;
  // Absolute posix paths, Windows drives and URL schemes, and any segment that leaves the
  // library ("" = protocol-relative "//", ".", ".."), do not name a file inside the library.
  if (value.startsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(value)) return false;
  return !value.split("/").some((segment) => segment === "" || segment === "." || segment === "..")
    && REFERENCE_IMAGE_EXT.test(value);
}

export function referencePathsOf(raw: unknown): readonly string[] | null {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_REFERENCE_PATHS) return null;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || !isValidReferencePath(item)) return null;
    if (!seen.has(item)) { seen.add(item); out.push(item); }
  }
  return out;
}
