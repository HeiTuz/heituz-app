import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { PresetFeedItemSchema } from "../../shared/preset/feedSchema.js";
import type { PresetFeedItem } from "../../shared/preset/feedTypes.js";
import { isInside } from "./exportGuard.js";
import { ensureThumb } from "./thumbnails.js";

const PROMPT_FILE = /^([A-Za-z0-9][A-Za-z0-9._-]{0,63})\.txt$/;
const IMAGE_FILE = /^([A-Za-z0-9][A-Za-z0-9._-]{0,63})\.(webp|png)$/i;

async function indexFiles(dir: string, pattern: RegExp): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const id = pattern.exec(entry.name)?.[1];
    if (!id) continue;
    if (!entry.isFile() || files.has(id)) throw new Error(`Expected one regular override file for ${id} in ${dir}`);
    files.set(id, join(dir, entry.name));
  }
  return files;
}

export async function assertSeparateInput(input: string, outDir: string): Promise<void> {
  if (await isInside(input, outDir) || await isInside(outDir, input)) {
    throw new Error(`The output directory must be separate from the inputs: ${input}`);
  }
}

export async function loadFeedOverrides(promptsDir: string, imagesDir?: string) {
  const prompts = await indexFiles(promptsDir, PROMPT_FILE);
  if (prompts.size === 0) throw new Error(`No .txt prompts in ${promptsDir}`);
  const images = imagesDir ? await indexFiles(imagesDir, IMAGE_FILE) : new Map<string, string>();
  return { prompts, images };
}

export type FeedOverrides = Awaited<ReturnType<typeof loadFeedOverrides>>;

export async function readOverridePrompt(item: PresetFeedItem, path: string): Promise<string> {
  const bytes = await readFile(path);
  const prompt = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes).replace(/\r?\n$/, "");
  const checked = PresetFeedItemSchema.safeParse({ ...item, prompt });
  if (!checked.success || checked.data.prompt !== prompt) throw new Error(`Invalid prompt: ${path}`);
  return prompt;
}

async function readOverrideImage(outDir: string, path: string) {
  const bytes = await readFile(path);
  const png = bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"));
  const webp = bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
  if (path.toLowerCase().endsWith(".png") ? !png : !webp) throw new Error(`Invalid override image format: ${path}`);
  try {
    return await ensureThumb(outDir, { bytes, sha256: createHash("sha256").update(bytes).digest("hex") });
  } catch (error) {
    throw new Error(`Cannot use override image: ${path}`, { cause: error });
  }
}

export async function applyFeedOverrides(items: readonly PresetFeedItem[], outDir: string, overrides: FeedOverrides) {
  const counts = { prompts: 0, covers: 0, written: 0, reused: 0 };
  const updated: PresetFeedItem[] = [];
  for (const item of items) {
    const promptPath = overrides.prompts.get(item.id);
    const imagePath = overrides.images.get(item.id);
    const prompt = promptPath ? await readOverridePrompt(item, promptPath) : item.prompt;
    if (promptPath) counts.prompts++;
    if (!imagePath) {
      updated.push(promptPath ? { ...item, prompt } : item);
      continue;
    }
    const thumb = await readOverrideImage(outDir, imagePath);
    counts.covers++;
    if (thumb.written) counts.written++;
    else counts.reused++;
    updated.push({ ...item, prompt, cover: thumb.path, images: [thumb.path, ...item.images.slice(1)] });
  }
  return { items: updated, counts };
}
