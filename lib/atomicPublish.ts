import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, open, readFile, rename, stat, unlink, type FileHandle } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { logEvent } from "./logger.js";

/**
 * Durable, exclusive file publication for generation results.
 *
 *   stage     write the bytes to a private file in the SAME directory and fsync it
 *   link      hard-link it to the final name; link(2) fails with EEXIST instead of replacing
 *   verify    read the published file back and compare sha256
 *   fsync dir make the new directory entry durable
 *
 * A published file is therefore never partially written, and never replaces an existing one.
 * On a filesystem that cannot hard-link (EXDEV, EPERM, ENOTSUP) the link step falls back to a
 * second same-directory copy that is fsynced, checked against the sha256 and renamed into place;
 * it keeps the "never replaces" and "verified" promises and only loses link(2)'s atomic exclusivity
 * between its last existence check and the rename.
 * The stage and link steps are separate so the run ledger can record the intent (final name
 * and sha256) between them: a crash after the link but before the ledger commit is then
 * recoverable from local evidence alone.
 */

export interface StagedFile {
  readonly stagingPath: string;
  readonly sha256: string;
  readonly bytes: number;
}

export class PublishConflictError extends Error {
  readonly code = "PUBLISH_CONFLICT";
  constructor(readonly finalPath: string, message: string) { super(message); }
}

export class PublishVerifyError extends Error {
  readonly code = "PUBLISH_VERIFY_FAILED";
  constructor(readonly finalPath: string, message: string) { super(message); }
}

export function sha256Hex(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

const STAGING_PREFIX = ".staging-";
const STAGING_SUFFIX = ".tmp";

export function isStagingName(name: string): boolean {
  return name.startsWith(STAGING_PREFIX) && name.endsWith(STAGING_SUFFIX);
}

/** Directory fsync is not available everywhere (Windows cannot open a directory; some filesystems answer EINVAL). */
const DIRECTORY_SYNC_UNSUPPORTED = new Set(["EISDIR", "EPERM", "EINVAL", "ENOTSUP"]);

type DirectoryOpener = (dir: string, flags: number) => Promise<Pick<FileHandle, "sync" | "close">>;

/**
 * Makes a directory entry durable. A platform or filesystem that cannot fsync a directory is
 * logged and skipped; every other failure (a full disk, an I/O error) is thrown, because the
 * entry may then be lost.
 */
export async function fsyncDirectory(dir: string, opener: DirectoryOpener = open): Promise<void> {
  try {
    const handle = await opener(dir, constants.O_RDONLY);
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "";
    if (!DIRECTORY_SYNC_UNSUPPORTED.has(code)) throw error;
    logEvent("storage", "directory_fsync_unsupported", { code, dir: basename(dir) });
  }
}

export async function stageFile(dir: string, bytes: Uint8Array): Promise<StagedFile> {
  const stagingPath = join(dir, `${STAGING_PREFIX}${randomUUID()}${STAGING_SUFFIX}`);
  const handle = await open(stagingPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } catch (error) {
    await handle.close().catch(() => undefined);
    await unlink(stagingPath).catch(() => undefined);
    throw error;
  }
  await handle.close();
  return { stagingPath, sha256: sha256Hex(bytes), bytes: bytes.byteLength };
}

export async function discardStaged(staged: Pick<StagedFile, "stagingPath">): Promise<void> {
  await unlink(staged.stagingPath).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
}

async function fileSha256(path: string): Promise<string | null> {
  try {
    return sha256Hex(await readFile(path));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/**
 * Publish a staged file under `finalPath` without ever overwriting.
 * `created` is false only when the same bytes were already published there (a retried commit).
 * A different file at that name is left untouched and reported as a conflict.
 * With `allowIdentical: false` any existing file raises the raw EEXIST instead.
 */
/** link(2) refusals that mean "this filesystem cannot hard-link here", not "this file is unavailable". */
const LINK_UNSUPPORTED = new Set(["EXDEV", "EPERM", "ENOTSUP", "EOPNOTSUPP"]);

export async function linkStaged(
  staged: StagedFile, finalPath: string, options: { allowIdentical?: boolean } = {},
): Promise<{ created: boolean }> {
  const { allowIdentical = true } = options;
  let created = true;
  try {
    await link(staged.stagingPath, finalPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "";
    if (LINK_UNSUPPORTED.has(code)) {
      logEvent("storage", "link_unsupported_copy_fallback", { code, file: basename(finalPath) });
      created = await copyIntoPlace(staged, finalPath, allowIdentical);
    } else {
      // `allowIdentical: false` hands the raw EEXIST to callers that treat any collision as an error.
      if (code !== "EEXIST" || !allowIdentical) throw error;
      if ((await fileSha256(finalPath)) !== staged.sha256) {
        throw new PublishConflictError(finalPath, "A different file already exists at the result path; it was left untouched");
      }
      created = false;
    }
  }
  const actual = await fileSha256(finalPath);
  if (actual !== staged.sha256) {
    throw new PublishVerifyError(finalPath, `Published file does not match its sha256 (${actual ?? "missing"} != ${staged.sha256})`);
  }
  await fsyncDirectory(dirname(finalPath));
  return { created };
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/**
 * The link-less publication: copy the staged bytes to a second private file next to the final
 * name, fsync and verify it, then rename it into place. Never replaces a file that is already
 * there (identical bytes count as published, anything else is a conflict).
 */
async function copyIntoPlace(staged: StagedFile, finalPath: string, allowIdentical: boolean): Promise<boolean> {
  const taken = async (): Promise<boolean> => {
    if (!(await exists(finalPath))) return false;
    if (!allowIdentical) throw Object.assign(new Error(`EEXIST: file already exists, copy '${finalPath}'`), { code: "EEXIST" });
    if ((await fileSha256(finalPath)) !== staged.sha256) {
      throw new PublishConflictError(finalPath, "A different file already exists at the result path; it was left untouched");
    }
    return true;
  };
  if (await taken()) return false;
  const copy = await stageFile(dirname(finalPath), await readFile(staged.stagingPath));
  try {
    if (copy.sha256 !== staged.sha256) {
      throw new PublishVerifyError(finalPath, `The staged file no longer matches its sha256 (${copy.sha256} != ${staged.sha256})`);
    }
    if (await taken()) return false;
    await rename(copy.stagingPath, finalPath);
    return true;
  } finally {
    await discardStaged(copy);
  }
}

/** stage + link + cleanup in one call, for results that need no ledger intent in between. */
export async function publishBytes(finalPath: string, bytes: Uint8Array): Promise<{ sha256: string; bytes: number; created: boolean }> {
  const staged = await stageFile(dirname(finalPath), bytes);
  try {
    const { created } = await linkStaged(staged, finalPath);
    return { sha256: staged.sha256, bytes: staged.bytes, created };
  } finally {
    await discardStaged(staged);
  }
}

/** Size and sha256 of a published file, or null when it is absent. */
export async function inspectPublished(path: string): Promise<{ sha256: string; bytes: number } | null> {
  const sha256 = await fileSha256(path);
  if (sha256 === null) return null;
  return { sha256, bytes: (await stat(path)).size };
}
