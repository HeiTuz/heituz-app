import { lstat, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { parsePresetFeed } from "../../shared/preset/feedSchema.js";
import { assertFeedFolder, lockFeedFolder } from "./exportGuard.js";
import { buildFeed, checkIdentity, writeFeed } from "./exportThreads.js";
import { applyFeedOverrides, assertSeparateInput, loadFeedOverrides } from "./feedOverrides.js";
import { writeAtomic } from "./thumbnails.js";

async function readIfPresent(path: string): Promise<Buffer | undefined> {
  try {
    return await readFile(path);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
}

async function copyThumbs(baseDir: string, outDir: string, paths: ReadonlySet<string>) {
  const directory = join(outDir, "thumbs");
  await mkdir(directory, { recursive: true });
  if (!(await lstat(directory)).isDirectory()) throw new Error(`Expected a thumbnail directory: ${directory}`);
  let written = 0;
  for (const path of paths) {
    const bytes = await readFile(join(baseDir, path));
    if (bytes.length === 0) throw new Error(`Empty thumbnail: ${path}`);
    const target = join(outDir, path);
    const current = await readIfPresent(target);
    if (current && !current.equals(bytes)) throw new Error(`Thumbnail differs from the published feed: ${path}`);
    if (current) continue;
    await writeAtomic(target, bytes);
    written++;
  }
  return { written, reused: paths.size - written, removed: 0 };
}

/** Derives a feed from a published snapshot and an explicit, run-ID keyed prompt directory. */
export async function exportPromptOverrides({ baseDir, promptsDir, imagesDir, outDir }: {
  readonly baseDir: string;
  readonly promptsDir: string;
  readonly imagesDir?: string;
  readonly outDir: string;
}) {
  for (const input of [baseDir, promptsDir, imagesDir]) if (input) await assertSeparateInput(input, outDir);
  const parsed = parsePresetFeed(JSON.parse(await readFile(join(baseDir, "feed.json"), "utf8")));
  if (parsed.ok === false) throw new Error(`Invalid base feed: ${parsed.error}`);
  const overrides = await loadFeedOverrides(promptsDir, imagesDir);
  const ids = new Set(parsed.feed.presets.map((item) => item.id));
  for (const [id, path] of [...overrides.prompts, ...overrides.images]) {
    if (!ids.has(id)) throw new Error(`No matching published preset: ${path}`);
  }
  await assertFeedFolder(outDir);
  await mkdir(outDir, { recursive: true });
  const release = await lockFeedFolder(outDir);
  try {
    const { items, counts } = await applyFeedOverrides(parsed.feed.presets, outDir, overrides);
    const feed = buildFeed(items);
    const originals = new Set(parsed.feed.presets.flatMap((item) => item.images));
    const keep = new Set(feed.presets.flatMap((item) => item.images).filter((path) => originals.has(path)));
    const copied = await copyThumbs(baseDir, outDir, keep);
    const thumbs = { written: copied.written + counts.written, reused: copied.reused + counts.reused, removed: 0 };
    const feedWritten = await writeFeed(outDir, feed);
    return { overridden: counts.prompts, covers: counts.covers, included: feed.presets.map((item) => item.id), thumbs, feedVersion: feed.feedVersion, generatedAt: feed.generatedAt, feedWritten, identity: checkIdentity(feed.presets, "report", []).identity };
  } finally {
    await release();
  }
}
