import { isAbsolute } from "node:path";

/**
 * Small previews of a run's stored images for an MCP client that can show them (heituz_run_status `thumbnails`). The images
 * themselves stay files: each preview is a JPEG of at most 512 px on its long side, read from the path the server reported.
 * A file this process cannot read (another machine, no path) is left out, never guessed at.
 */

export const MAX_THUMBNAILS = 8;
const LONG_EDGE = 512;

export interface ImageContent { readonly type: "image"; readonly data: string; readonly mimeType: "image/jpeg" }

/** The `files[].path` values of a `workflow status --json` answer, absolute ones only, in order. */
export function storedPathsOf(stdout: string): string[] {
  try {
    const parsed = JSON.parse(stdout.trim().split("\n").at(-1) ?? "") as { files?: Array<{ path?: unknown }> };
    return (parsed.files ?? []).map((file) => file.path).filter((path): path is string => typeof path === "string" && isAbsolute(path));
  } catch {
    return [];
  }
}

export async function thumbnailsOf(paths: readonly string[]): Promise<ImageContent[]> {
  const { default: sharp } = await import("sharp");
  const previews: ImageContent[] = [];
  for (const path of paths.slice(0, MAX_THUMBNAILS)) {
    const data = await sharp(path).rotate().resize(LONG_EDGE, LONG_EDGE, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer()
      .catch(() => null);
    if (data) previews.push({ type: "image", data: data.toString("base64"), mimeType: "image/jpeg" });
  }
  return previews;
}
