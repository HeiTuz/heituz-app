import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { open, rename, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import { fsyncDirectory } from "./atomicPublish.js";

/**
 * Replace `path` with `data` as JSON: write a sibling temp file, fsync it, rename over the
 * target, then fsync the directory so the rename itself survives a crash. A reader sees the
 * old file or the new one, never a partial write.
 */
export async function atomicWriteJson(path: string, data: unknown): Promise<void> {
  const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  const handle = await open(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o666);
  try {
    try {
      await handle.writeFile(JSON.stringify(data));
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(tmp, path);
    await fsyncDirectory(dirname(path));
  } finally {
    await unlink(tmp).catch(() => undefined);
  }
}

export async function safeWriteSidecar(path: string, data: unknown): Promise<void> {
  try {
    await atomicWriteJson(path, data);
  } catch {
    // Sidecar failures are best-effort; atomicWriteJson owns temp cleanup.
  }
}
