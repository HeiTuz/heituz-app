import { createHash } from "node:crypto";
import { fetchServer, request } from "./client.js";
import type { AttachedElement, AttachedImage } from "./workflowAttach.js";
import type { ReferenceFile } from "./workflowReferenceFiles.js";

/**
 * Reuse of the elements an earlier `workflow plan --edits` made, so a run does not copy the same photos into the library again.
 *
 * An element is reused only when every claim below holds, all read through the app's existing routes (`GET /api/assets` filtered by
 * kind and tag, `GET /generated/<file>`):
 *  - it carries the attach tag and kind "element", and the version-1 `metadata.workflowAttach` record this tool wrote;
 *  - the record is committed: the plan that made it was accepted, so no other call is about to clean it up;
 *  - its ordered `sources` are the sha256 of the photos named now, and `metadata.refs` / `filePath` are the stored files it recorded;
 *  - each stored file still has the recorded sha256.
 * An element without that record (made by a person, by an older command, or edited since) is never guessed at.
 */

export const WORKFLOW_ATTACH_TAG = "imggen2.workflow-attach";
export const ATTACH_RECORD_VERSION = 1;
const PAGE_LIMIT = 500;
const MAX_PAGES = 4;

interface AttachRecord { version: number; committed: boolean; sources: string[]; stored: Array<{ filename: string; sha256: string }> }
interface AssetLike { id?: unknown; kind?: unknown; name?: unknown; filePath?: unknown; tags?: unknown; metadata?: unknown }

/** The `metadata` of an attach element: the scene element fields the app requires plus the record that makes it reusable. */
export function attachMetadata(name: string, images: readonly AttachedImage[], committed: boolean): Record<string, unknown> {
  const workflowAttach: AttachRecord = {
    version: ATTACH_RECORD_VERSION, committed,
    sources: images.map((image) => image.sourceSha256),
    stored: images.map((image) => ({ filename: image.filename, sha256: image.storedSha256 })),
  };
  return { elementKind: "scene", name, refs: images.map((image) => image.filename), workflowAttach };
}

const isStrings = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === "string");

function attachRecord(metadata: unknown): AttachRecord | null {
  const record = (metadata as { workflowAttach?: Partial<AttachRecord> } | null)?.workflowAttach;
  if (!record || record.version !== ATTACH_RECORD_VERSION || typeof record.committed !== "boolean") return null;
  if (!isStrings(record.sources)) return null;
  if (!Array.isArray(record.stored) || record.stored.some((item) => typeof item?.filename !== "string" || typeof item?.sha256 !== "string")) return null;
  return record as AttachRecord;
}

const committedRecord = (metadata: unknown): AttachRecord | null => {
  const record = attachRecord(metadata);
  return record?.committed === true ? record : null;
};

const sameSources = (record: AttachRecord, sources: readonly string[]): boolean =>
  record.sources.length === sources.length && record.sources.every((sha, index) => sha === sources[index]);

const sameStored = (record: AttachRecord, stored: ReadonlyArray<{ filename: string; sha256: string }>): boolean =>
  record.stored.length === stored.length
  && record.stored.every((item, index) => item.filename === stored[index]!.filename && item.sha256 === stored[index]!.sha256);

const sameRefs = (asset: AssetLike, record: AttachRecord): boolean => {
  const refs = (asset.metadata as { refs?: unknown }).refs;
  return isStrings(refs) && refs.length === record.stored.length
    && refs.every((ref, index) => ref === record.stored[index]!.filename) && asset.filePath === refs[0];
};

const isOurElement = (asset: AssetLike | undefined): boolean =>
  typeof asset?.id === "string" && asset.kind === "element" && isStrings(asset.tags) && asset.tags.includes(WORKFLOW_ATTACH_TAG);

/** The recorded claims that can be checked without reading a file; the committed record when all hold. */
function matchingRecord(asset: AssetLike, files: readonly ReferenceFile[]): AttachRecord | null {
  if (!isOurElement(asset)) return null;
  const record = committedRecord(asset.metadata);
  if (!record || !sameSources(record, files.map((file) => file.sourceSha256)) || !sameRefs(asset, record)) return null;
  return record;
}

/** The app's read-back proves the element is still this call's uncommitted one only with our own record, uncommitted and naming these photos; anything else is unknown, and unknown is never deleted. */
function provenUncommitted(readBack: AssetLike | undefined, elementId: string, images: readonly AttachedImage[]): boolean {
  if (!isOurElement(readBack) || readBack!.id !== elementId) return false;
  const record = attachRecord(readBack!.metadata);
  if (!record || record.committed !== false || !sameRefs(readBack!, record)) return false;
  return sameSources(record, images.map((image) => image.sourceSha256))
    && sameStored(record, images.map((image) => ({ filename: image.filename, sha256: image.storedSha256 })));
}

async function storedShaOf(base: string, filename: string): Promise<string | null> {
  const res = await fetchServer(base, `/generated/${encodeURIComponent(filename)}`).catch(() => null);
  if (!res?.ok) return null;
  return createHash("sha256").update(Buffer.from(await res.arrayBuffer())).digest("hex");
}

async function verified(base: string, record: AttachRecord): Promise<boolean> {
  for (const item of record.stored) if (await storedShaOf(base, item.filename) !== item.sha256) return false;
  return true;
}

function reusedElement(asset: AssetLike, record: AttachRecord, files: readonly ReferenceFile[]): AttachedElement {
  const images = record.stored.map((item, index): AttachedImage => ({
    path: files[index]!.path, sourceSha256: files[index]!.sourceSha256, storedSha256: item.sha256, filename: item.filename,
  }));
  return { elementId: asset.id as string, elementName: typeof asset.name === "string" ? asset.name : files[0]!.basename,
    thumbnailUrl: `/generated/${encodeURIComponent(images[0]!.filename)}`, refCount: images.length, images, owned: false };
}

/**
 * The newest committed attach element that holds exactly these photos, in this order, with its stored files unchanged; null when
 * there is none or the app cannot be asked (the caller then makes a new one).
 */
export async function findReusableElement(base: string, files: readonly ReferenceFile[]): Promise<AttachedElement | null> {
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const query: string = `/api/assets?kind=element&tag=${encodeURIComponent(WORKFLOW_ATTACH_TAG)}&limit=${PAGE_LIMIT}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const answer: { assets?: AssetLike[]; nextCursor?: string | null } | null = await request<{ assets?: AssetLike[]; nextCursor?: string | null }>(base, query).catch(() => null);
    if (!answer || !Array.isArray(answer.assets)) return null;
    for (const asset of answer.assets) {
      const record = matchingRecord(asset, files);
      if (record && await verified(base, record)) return reusedElement(asset, record, files);
    }
    cursor = typeof answer.nextCursor === "string" ? answer.nextCursor : null;
    if (!cursor) return null;
  }
  return null;
}

/**
 * Marks the elements this call made as reusable once their plan was accepted, and returns the records with the committed ones
 * released (owned false): another call may reuse them, so nothing of this call removes them any more. When the PATCH answer is lost
 * the app is asked: the element stays owned only when that read-back proves it is still this call's own uncommitted element, and
 * every other answer — no reply, no asset, or metadata that is not the record written here — is released, never deleted.
 * Reused elements are not touched.
 */
export async function commitAttached<T extends { readonly elementId: string; readonly elementName: string; readonly images: readonly AttachedImage[]; readonly owned: boolean }>(base: string, attached: readonly T[]): Promise<T[]> {
  const records: T[] = [];
  for (const entry of attached) {
    if (!entry.owned) { records.push(entry); continue; }
    const id = encodeURIComponent(entry.elementId);
    const answered = await request(base, `/api/assets/${id}`, {
      method: "PATCH", body: { metadata: attachMetadata(entry.elementName, entry.images, true) },
    }).then(() => true, () => false);
    const readBack = answered ? undefined : await request<{ asset?: AssetLike }>(base, `/api/assets/${id}`).catch(() => undefined);
    records.push(!answered && provenUncommitted(readBack?.asset, entry.elementId, entry.images) ? entry : { ...entry, owned: false });
  }
  return records;
}
