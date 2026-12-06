import type { AssetItem } from "../store/storeDomainTypes";
import { createAsset, deleteAsset, getAssets } from "./api-assets";
import { fetchApi } from "./api-core";
import { importLocalImage } from "./api-generation";
import { compressToBase64 } from "./compress";
import { STYLES_STUDIO_STORAGE_KEY } from "../store/persistenceRegistry";

/**
 * "My photos" are ordinary image assets carrying this tag. The file goes into the library through the local import route,
 * so nothing new is stored on the server and the photo is never registered as an element.
 */
export const MY_PHOTO_TAG = "my-photo";

export interface MyPhoto {
  readonly id: string;
  readonly filePath: string;
  readonly url: string;
}

export function generatedMediaUrl(path: string): string {
  return `/generated/${path.split("/").map(encodeURIComponent).join("/")}`;
}

function toMyPhoto(asset: AssetItem): MyPhoto | null {
  if (asset.kind !== "image" || !asset.filePath) return null;
  return { id: asset.id, filePath: asset.filePath, url: generatedMediaUrl(asset.filePath) };
}

export async function listMyPhotos(): Promise<MyPhoto[]> {
  const photos: MyPhoto[] = [];
  let cursor: string | null = null;
  do {
    const page = await getAssets({ kind: "image", tag: MY_PHOTO_TAG, folderId: null, q: "", cursor, limit: 60 });
    photos.push(...page.assets.flatMap((asset) => toMyPhoto(asset) ?? []));
    cursor = page.nextCursor;
  } while (cursor);
  return photos;
}

export async function addMyPhoto(file: File): Promise<MyPhoto> {
  const item = await importLocalImage(file);
  if (!item.filename) throw new Error("Import returned no file");
  const { asset } = await createAsset({ kind: "image", filePath: item.filename, name: file.name.slice(0, 80), tags: [MY_PHOTO_TAG] });
  const photo = toMyPhoto(asset);
  if (!photo) throw new Error("Saved photo has no file");
  return photo;
}

/** Removes the "my photo" mark only; the imported file stays in the library like any other result. */
export async function removeMyPhoto(id: string): Promise<void> {
  await deleteAsset(id);
}

/**
 * Reads a stored photo back as base64 (no data-URL prefix), the form `references` takes on the generate route. A phone photo is
 * often larger than the server's reference cap, so it goes through the same compression the create screen's attachments use.
 */
export async function photoAsReference(photo: MyPhoto, signal?: AbortSignal): Promise<string> {
  const res = await fetchApi(photo.url, { signal });
  if (!res.ok) throw new Error(`Photo could not be read (${res.status})`);
  const blob = await res.blob();
  const dataUrl = await compressToBase64(new File([blob], photo.filePath.split("/").at(-1) ?? "photo", { type: blob.type || "image/png" }));
  return dataUrl.slice(dataUrl.indexOf(",") + 1);
}

export interface StylesStudioPrefs {
  readonly defaultPhotoId: string | null;
  readonly styleId: string | null;
  /** Photos of the same person sent together with the picked one (A6), in the order they were marked. */
  readonly companionIds: readonly string[];
}

export function loadStylesStudioPrefs(): StylesStudioPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(STYLES_STUDIO_STORAGE_KEY) ?? "null") as Partial<StylesStudioPrefs> | null;
    return {
      defaultPhotoId: typeof raw?.defaultPhotoId === "string" ? raw.defaultPhotoId : null,
      styleId: typeof raw?.styleId === "string" ? raw.styleId : null,
      companionIds: Array.isArray(raw?.companionIds) ? raw.companionIds.filter((id): id is string => typeof id === "string") : [],
    };
  } catch {
    return { defaultPhotoId: null, styleId: null, companionIds: [] };
  }
}

export function saveStylesStudioPrefs(prefs: StylesStudioPrefs): void {
  try {
    localStorage.setItem(STYLES_STUDIO_STORAGE_KEY, JSON.stringify(prefs));
  } catch { /* best-effort: a device convenience only */ }
}
