import { copyFile, mkdtemp, rename, rm, unlink, writeFile } from "fs/promises";
import { join } from "path";

async function backupSidecar(source: string, backup: string): Promise<boolean> {
  try {
    await copyFile(source, backup);
    return true;
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return false;
    throw error;
  }
}

interface CanvasCommit {
  readonly directory: string;
  readonly imagePath: string;
  readonly sidecarPath: string;
  readonly png: Buffer;
  readonly metadata: string;
}

/** Prepare both files before publication. Publish PNG last, so a failed create never enters history via its XMP.
 * On updates the old PNG remains intact until the final atomic rename; restore the old sidecar if that rename fails.
 * This is exception rollback, not a crash-atomic two-file filesystem transaction.
 */
export async function commitCanvasVersion(input: CanvasCommit): Promise<void> {
  const transaction = await mkdtemp(join(input.directory, ".canvas-transaction-"));
  // Neither staged nor backup image names have media extensions: gallery scanning cannot discover them.
  const image = join(transaction, "image.pending");
  const metadata = join(transaction, "metadata.json");
  const backup = join(transaction, "metadata.backup");
  let retainRecovery = false;
  try {
    await writeFile(image, input.png);
    await writeFile(metadata, input.metadata);
    const hadSidecar = await backupSidecar(input.sidecarPath, backup);
    await rename(metadata, input.sidecarPath);
    try {
      await rename(image, input.imagePath);
    } catch (failure) {
      try {
        if (hadSidecar) await rename(backup, input.sidecarPath);
        else await unlink(input.sidecarPath);
      } catch (rollback) {
        retainRecovery = true;
        throw Object.assign(new AggregateError([failure, rollback], `Canvas save and rollback failed; recovery files retained at ${transaction}`), {
          code: "CANVAS_VERSION_ROLLBACK_FAILED", recoveryPath: transaction,
        });
      }
      throw failure;
    }
  } finally {
    if (!retainRecovery) {
      await rm(transaction, { recursive: true, force: true }).catch((error: unknown) => {
        console.warn("[canvas] transaction cleanup failed:", transaction, error);
      });
    }
  }
}
