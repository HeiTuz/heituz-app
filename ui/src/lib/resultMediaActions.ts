import { fetchApi } from "./api-core";
import type { GenerateItem } from "../types";
import { customerFilename } from './customerDisplay';

export function resultMediaSource(item: Pick<GenerateItem, "url" | "image">): string {
  return item.url || item.image;
}

export function downloadResult(item: Pick<GenerateItem, "url" | "image" | "filename">): void {
  const anchor = document.createElement("a");
  anchor.href = resultMediaSource(item);
  anchor.download = customerFilename(item.filename?.split(/[\\/]/).pop()) || "generated.png";
  anchor.click();
}

export async function copyImageSourceToClipboard(source: string): Promise<void> {
  const response = await fetchApi(source);
  if (!response.ok) throw new Error(`Image fetch failed: ${response.status}`);
  const blob = await response.blob();
  let png = blob;
  if (blob.type !== "image/png") {
    const image = new Image();
    const url = URL.createObjectURL(blob);
    try {
      await new Promise<void>((resolve, reject) => { image.onload = () => resolve(); image.onerror = reject; image.src = url; });
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      canvas.getContext("2d")!.drawImage(image, 0, 0);
      png = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error("PNG conversion failed")), "image/png"));
    } finally { URL.revokeObjectURL(url); }
  }
  await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
}

export async function copyResultText(
  value: string, success: () => void, failure: () => void,
): Promise<void> {
  try { await navigator.clipboard.writeText(value); success(); }
  catch { failure(); }
}

export async function copyResultImage(
  source: () => string | Promise<string>, success: () => void, failure: () => void,
): Promise<void> {
  try { await copyImageSourceToClipboard(await source()); success(); }
  catch { failure(); }
}
