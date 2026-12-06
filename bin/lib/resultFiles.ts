import { randomBytes } from "node:crypto";
import { link, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, resolve, win32 } from "node:path";

/**
 * Where a result the server names may be written, and how. Every CLI download uses these rules, so a server (or whatever
 * answers as one) cannot place a file outside the directory the user chose or replace a file that is already there:
 *
 *  - the name is data, not a path: a plain file name only (no separator of either kind, no `.`/`..`, nothing absolute, no
 *    NUL, not empty, at most 255 characters);
 *  - the resolved target must be exactly one level below the resolved directory (dirname compare);
 *  - a file is never replaced: the bytes are written to a temporary file next to the target and published with an exclusive
 *    link, so a write that fails halfway leaves no truncated result under the real name. Identical bytes already there are
 *    what was asked for; anything else is a conflict. (An explicit `--out` follows the same rule: re-running to the same path
 *    with a different image needs the old file moved first.)
 */

/** Exit code of a refused or conflicting result file. */
export const RESULT_FILE_EXIT = 6;

export type ResultFileErrorCode = "RESULT_NAME_UNSAFE" | "RESULT_FILE_CONFLICT";

export class ResultFileError extends Error {
  constructor(readonly code: ResultFileErrorCode, message: string) {
    super(message);
    this.name = "ResultFileError";
  }
}

export function isResultFileError(error: unknown): error is ResultFileError {
  return error instanceof ResultFileError;
}

/** The name of a stored result, as the server says it. */
export function safeResultName(filename: unknown): string {
  const bad = typeof filename !== "string" || filename.length === 0 || filename.length > 255 || filename.includes("\0")
    || /[\\/]/.test(filename) || filename === "." || filename === ".." || isAbsolute(filename) || win32.isAbsolute(filename);
  if (bad) throw new ResultFileError("RESULT_NAME_UNSAFE", `the server named a stored result that is not a plain file name: ${JSON.stringify(String(filename).slice(0, 80))}`);
  return filename as string;
}

/** Where a server-named result goes inside a directory: exactly one level below it, or nowhere. */
export function resultTargetIn(outDir: string, filename: unknown): string {
  const name = safeResultName(filename);
  const root = resolve(outDir);
  const target = resolve(root, name);
  if (dirname(target) !== root) throw new ResultFileError("RESULT_NAME_UNSAFE", `refusing to write outside ${root}: ${JSON.stringify(name)}`);
  return target;
}

/**
 * Writes `bytes` to `target` without replacing anything: identical bytes already there are fine, a different file is a
 * conflict. `label` names the result in the message (the server's file name, which may differ from the target's).
 */
export async function placeResultFile(target: string, bytes: Buffer, label: string): Promise<void> {
  await mkdir(dirname(target) || ".", { recursive: true });
  const temp = `${target}.${process.pid}.${randomBytes(4).toString("hex")}.part`;
  const conflict = async (): Promise<void> => {
    const existing = await readFile(target).catch(() => null);
    if (existing && existing.equals(bytes)) return;
    throw new ResultFileError("RESULT_FILE_CONFLICT", `${target} already exists and is a different file; choose another path or remove it (the result is stored as ${label})`);
  };
  try {
    await writeFile(temp, bytes, { flag: "wx" });
    try {
      await link(temp, target);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EEXIST") return await conflict();
      // A file system that cannot make links (some external or network volumes): create the target exclusively instead.
      if (code !== "EPERM" && code !== "ENOTSUP" && code !== "EXDEV" && code !== "ENOSYS") throw error;
      try {
        await writeFile(target, bytes, { flag: "wx" });
      } catch (direct) {
        if ((direct as NodeJS.ErrnoException).code !== "EEXIST") { await rm(target, { force: true }).catch(() => undefined); throw direct; }
        await conflict();
      }
    }
  } finally {
    await rm(temp, { force: true }).catch(() => undefined);
  }
}

/**
 * The target of a downloaded result: the user's explicit file when given, else the server-named file inside the chosen
 * directory, else (when `fallbackDir` is given) inside that directory, else nowhere.
 */
export function downloadTarget(options: { out?: string | undefined; outDir?: string | undefined; filename: unknown; fallbackDir?: string }): string | undefined {
  if (options.out) return options.out;
  const dir = options.outDir ?? options.fallbackDir;
  return dir ? resultTargetIn(dir, options.filename) : undefined;
}
