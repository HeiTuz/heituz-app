import { runOf } from "./runReport.js";
import { storedFilesOf, type StoredFile } from "./runOutcome.js";

/**
 * The files the server's ledger says a request stored, with the path where the server found each on its own disk.
 * A command that was handed the image bytes may run with another library folder (or cwd) than that server, so the
 * folder the CLI knows is not where the stored file is. A ledger that cannot be read gives no files, never a guess.
 */
export async function serverFilesOf(base: string, requestId: string): Promise<StoredFile[]> {
  const view = await runOf(base, requestId).catch(() => null);
  return view ? storedFilesOf(view) : [];
}

/** The server's path of one result: matched by file name when the response named it, else by position. Null when it did not say. */
export function serverPathOf(files: readonly StoredFile[], filename: unknown, index: number): string | null {
  const file = typeof filename === "string" && filename !== "" ? files.find((entry) => entry.filename === filename) : files[index];
  return file?.path ?? null;
}
