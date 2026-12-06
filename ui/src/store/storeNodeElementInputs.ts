import { getAssetById } from "../lib/api-assets";
import { assetMediaUrl } from "../lib/assetPreview";
import { elementReferenceFilenames, upsertElementCatalog } from "../lib/elementCatalog";
import type { ElementInputNode } from "../lib/nodeElementInputs";
import { fetchAsDataUrl } from "../lib/image";
import type { AppState } from "./storeTypes";
type StoreSet = (p: Partial<AppState>) => void; type StoreGet = () => AppState;
/**
 * Resolve every upstream element input before a run (WP 120 EN,
 * Socrates B3): missing/deleted elements block; existing elements are
 * re-fetched so the run uses the LATEST refs/notes and records a revision
 * snapshot on the element node. Returns ref dataURLs to merge into the
 * request, or the blocking element's display name.
 */
export async function resolveElementInputsForRun(
  inputs: ElementInputNode[],
  set: StoreSet,
  get: StoreGet,
): Promise<{ ok: true; referenceDataUrls: string[]; notes: string[]; elementIds: string[]; revisions: Record<string, unknown> } | { ok: false; name: string }> {
  const dataUrls: string[] = [];
  const notes: string[] = [];
  const elementIds: string[] = [];
  const revisions: Record<string, unknown> = {};
  for (const input of inputs) {
    if (input.missing || !input.elementId) {
      if (input.missing) return { ok: false, name: input.name };
      continue;
    }
    let asset;
    try {
      asset = (await getAssetById(input.elementId)).asset;
    } catch {
      return { ok: false, name: input.name };
    }
    // Keep the catalog fresh and snapshot the resolved revision on the node.
    const catalog = upsertElementCatalog(get().elementCatalog, asset);
    const revision = (asset as unknown as Record<string, unknown>).updatedAt ?? asset.createdAt;
    elementIds.push(asset.id);
    revisions[asset.id] = revision;
    if (typeof asset.notes === "string" && asset.notes.trim()) notes.push(`${asset.name}: ${asset.notes.trim()}`);
    set({
      elementCatalog: catalog,
      graphNodes: get().graphNodes.map((n) => n.id === input.nodeId
        ? { ...n, data: { ...n.data, resolvedRevision: revision, missing: false } as typeof n.data }
        : n),
    });
    for (const file of elementReferenceFilenames(asset)) {
      try {
        const dataUrl = await fetchAsDataUrl(assetMediaUrl(file));
        if (!dataUrls.includes(dataUrl)) dataUrls.push(dataUrl);
      } catch { /* an unreadable ref is dropped, not fatal */ }
    }
  }
  return { ok: true, referenceDataUrls: dataUrls, notes, elementIds, revisions };
}
