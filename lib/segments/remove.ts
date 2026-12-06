import { createHash } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { config } from "../../config.js";
import { SEGMENTS_DIR_NAME } from "../appPaths.js";

/** Cut-outs follow their source image out of the library. A source already gone leaves nothing to find. */
export async function removeSegmentsOf(source: string, root = config.storage.generatedDir): Promise<void> {
  const bytes = await readFile(source).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!bytes) return;
  const hash = createHash("sha256").update(bytes).digest("hex");
  await rm(join(root, SEGMENTS_DIR_NAME, hash), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
}
