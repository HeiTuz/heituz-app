import { createHash } from "node:crypto";
import { fetchServer, request, type CliRequestError } from "./client.js";
import type { ReferenceFile } from "./workflowReferenceFiles.js";
import { attachMetadata, findReusableElement, WORKFLOW_ATTACH_TAG } from "./workflowAttachReuse.js";

/**
 * Puts photos on an image-load node the way the studio's "load image" button does (ui/src/components/node-canvas/
 * NodeReferenceLoader.tsx): each photo goes to the library (`POST /api/history/import-local`), then one scene element holds
 * them all (`POST /api/assets`, `metadata.refs` = the library file names), and the node points at that element. The library keeps
 * its own copy of every photo (it embeds metadata), so the bytes the run will read are the stored copy's: each one is read back
 * once, and its sha256 is what the run plan has to show for the photo to be known to have been sent.
 *
 * What it makes in the app (library files, elements) is undone when the attach fails half way or the plan is refused:
 * `discardAttached` removes the element first, then the files, and says what the app would not remove.
 */

/** Names the assets this tool made, so they can be told from the ones a person made in the app. */
export { WORKFLOW_ATTACH_TAG };

export interface AttachedImage {
  readonly path: string;
  readonly sourceSha256: string;
  readonly storedSha256: string;
  readonly filename: string;
}

export interface AttachedElement {
  readonly elementId: string;
  readonly elementName: string;
  readonly thumbnailUrl: string | null;
  readonly refCount: number;
  readonly images: readonly AttachedImage[];
  /** True when this call made the element and its files (only those are removed again); false for a reused one. */
  readonly owned: boolean;
}

/** What this tool made in the app: library file names and element ids. */
export interface AttachedThings { readonly files: readonly string[]; readonly elementIds: readonly string[] }

export class AttachError extends Error {
  readonly code = "WORKFLOW_REFERENCE_ATTACH_FAILED";
  /** What the failed attach made and could not remove again (set once the cleanup has run). */
  leftovers: AttachedThings = { files: [], elementIds: [] };
  constructor(message: string, readonly stage: "import" | "read-back" | "element", readonly path: string | null, readonly serverCode: string | null) {
    super(message);
  }
}

/** True when the app answered that the thing is not there (already gone is as good as removed). */
const isGone = (error: unknown): boolean => (error as CliRequestError).status === 404;

/**
 * Removes what an attach made: the elements first (so nothing points at the files), then the library files, permanently (they
 * were made seconds ago by this command and nobody else holds them). Returns what is still in the app.
 */
export async function discardAttached(base: string, made: AttachedThings): Promise<AttachedThings> {
  const elementIds: string[] = [];
  for (const id of made.elementIds) {
    await request(base, `/api/assets/${encodeURIComponent(id)}`, { method: "DELETE" }).catch((e: unknown) => { if (!isGone(e)) elementIds.push(id); });
  }
  const files: string[] = [];
  for (const name of made.files) {
    await request(base, `/api/history/${encodeURIComponent(name)}/permanent`, { method: "DELETE" }).catch((e: unknown) => { if (!isGone(e)) files.push(name); });
  }
  return { files, elementIds };
}

export const isNothing = (things: AttachedThings): boolean => things.files.length === 0 && things.elementIds.length === 0;

/** The things this call made in the app (what `discardAttached` has to remove): reused elements and their files are left out. */
export const thingsOf = (attached: ReadonlyArray<{ readonly elementId: string; readonly images: readonly AttachedImage[]; readonly owned: boolean }>): AttachedThings => {
  const own = attached.filter((entry) => entry.owned);
  return { files: own.flatMap((entry) => entry.images.map((image) => image.filename)), elementIds: own.map((entry) => entry.elementId) };
};

const sha256Hex = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

function failed(stage: AttachError["stage"], path: string | null, error: unknown): never {
  const err = error as CliRequestError;
  const code = typeof err.code === "string" ? err.code : null;
  throw new AttachError(`${stage === "import" ? "importing" : stage === "read-back" ? "reading back" : "creating the element for"} ${path ?? "the photos"} failed: ${err.message}${code ? ` (${code})` : ""}`, stage, path, code);
}

async function importOne(base: string, file: ReferenceFile, made: string[]): Promise<{ filename: string; url: string | null; storedSha256: string }> {
  const answer = await request<{ item?: { filename?: unknown; url?: unknown; image?: unknown } }>(base, "/api/history/import-local", {
    method: "POST", body: file.bytes, raw: true,
    headers: { "Content-Type": file.mime, "X-Imggen2-Original-Filename": encodeURIComponent(file.basename) },
  }).catch((e: unknown) => failed("import", file.path, e));
  const filename = typeof answer?.item?.filename === "string" ? answer.item.filename : "";
  if (!filename) failed("import", file.path, new Error("the app did not name the imported file"));
  made.push(filename);
  const url = typeof answer.item?.url === "string" ? answer.item.url : typeof answer.item?.image === "string" ? answer.item.image : null;
  const stored = await fetchServer(base, url ?? `/generated/${encodeURIComponent(filename)}`).then(async (res) => {
    if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { code: null });
    return Buffer.from(await res.arrayBuffer());
  }).catch((e: unknown) => failed("read-back", file.path, e));
  return { filename, url, storedSha256: sha256Hex(stored) };
}

/**
 * Imports the photos in order and makes one element of them. The first failure stops it and removes the files already imported
 * (`error.leftovers` lists any the app would not delete).
 */
export async function attachReferenceFiles(base: string, files: readonly ReferenceFile[]): Promise<AttachedElement> {
  const reused = await findReusableElement(base, files);
  if (reused) return reused;
  const images: AttachedImage[] = [];
  const made: string[] = [];
  try {
    let thumbnailUrl: string | null = null;
    for (const file of files) {
      const imported = await importOne(base, file, made);
      thumbnailUrl ??= imported.url;
      images.push({ path: file.path, sourceSha256: file.sourceSha256, storedSha256: imported.storedSha256, filename: imported.filename });
    }
    const first = files[0]!;
    const name = (files.length > 1 ? `${first.basename} +${files.length - 1}` : first.basename).slice(0, 80) || "reference";
    const { asset } = await request<{ asset?: { id?: unknown } }>(base, "/api/assets", {
      method: "POST",
      body: { kind: "element", name, filePath: images[0]!.filename, tags: [WORKFLOW_ATTACH_TAG],
        metadata: attachMetadata(name, images, false) },
    }).catch((e: unknown) => failed("element", null, e));
    const elementId = typeof asset?.id === "string" ? asset.id : "";
    if (!elementId) failed("element", null, new Error("the app did not return the element's id"));
    return { elementId, elementName: name, thumbnailUrl, refCount: images.length, images, owned: true };
  } catch (error) {
    if (error instanceof AttachError) error.leftovers = await discardAttached(base, { files: made, elementIds: [] });
    throw error;
  }
}

/**
 * Imports the photos of a styling node's slots in order: library files only, no element (the node points at the files itself).
 * The first failure stops it and removes the files already imported (`error.leftovers` lists any the app would not delete).
 */
export async function attachSlotFiles(base: string, files: readonly ReferenceFile[]): Promise<AttachedImage[]> {
  const images: AttachedImage[] = [];
  const made: string[] = [];
  try {
    for (const file of files) {
      const imported = await importOne(base, file, made);
      images.push({ path: file.path, sourceSha256: file.sourceSha256, storedSha256: imported.storedSha256, filename: imported.filename });
    }
    return images;
  } catch (error) {
    if (error instanceof AttachError) error.leftovers = await discardAttached(base, { files: made, elementIds: [] });
    throw error;
  }
}
