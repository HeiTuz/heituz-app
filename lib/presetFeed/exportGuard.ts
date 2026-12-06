import { lstat, open, readdir, readFile, realpath, stat, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/**
 * What keeps an export from doing harm: it never writes inside the source, it only works in a folder that is a feed folder (or
 * empty or new), and two exports never run in the same folder at once.
 */

/** The real path of `path`, or of its nearest existing parent with the rest appended (the folder may not exist yet). Symlinks and letter case resolve the way the disk does. */
async function realOrParent(path: string): Promise<string> {
  const absolute = resolve(path);
  try {
    return await realpath(absolute);
  } catch {
    const parent = dirname(absolute);
    return parent === absolute ? absolute : join(await realOrParent(parent), absolute.slice(parent.length + 1));
  }
}

/** Whether `child` is `parent` or below it. A name that merely starts with two dots (`..cache`) is below, not outside. */
export async function isInside(parent: string, child: string): Promise<boolean> {
  const path = relative(await realOrParent(parent), await realOrParent(child));
  return path === "" || (path.split(sep)[0] !== ".." && !isAbsolute(path));
}

export async function assertSourceAndTarget(sourceDir: string, outDir: string): Promise<void> {
  if (await isInside(sourceDir, outDir)) throw new Error(`The output directory must be outside the source (${sourceDir}); the source is never written.`);
  const runs = await stat(join(sourceDir, "runs")).catch(() => null);
  if (!runs?.isDirectory()) throw new Error(`${join(sourceDir, "runs")} is not a directory; give the root of the Threads daily project.`);
}

const OWN_FILES = new Set(["feed.json", "thumbs", ".export.lock", ".metrics-freeze"]);

/** The output folder must be new, empty, or hold a feed: the export removes thumbnails it does not name, so it must not run in some other folder. */
export async function assertFeedFolder(outDir: string): Promise<void> {
  const names = await readdir(outDir).catch(() => [] as string[]);
  if (names.length > 0 && !names.some((name) => OWN_FILES.has(name))) {
    throw new Error(`${outDir} is not empty and holds no feed (feed.json or thumbs/); use a folder of its own for the feed.`);
  }
  if (names.includes("thumbs") && !(await lstat(join(outDir, "thumbs"))).isDirectory()) {
    throw new Error(`Expected a thumbnail directory: ${join(outDir, "thumbs")}`);
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Takes `<outDir>/.export.lock`; a lock whose process is gone is taken over. Returns the function that releases it. */
export async function lockFeedFolder(outDir: string): Promise<() => Promise<void>> {
  const path = join(outDir, ".export.lock");
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const handle = await open(path, "wx");
      await handle.writeFile(String(process.pid));
      await handle.close();
      return () => unlink(path).catch(() => undefined);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const owner = Number(await readFile(path, "utf8").catch(() => ""));
      if (owner > 0 && alive(owner)) throw new Error(`Another export is running in ${outDir} (process ${owner}).`, { cause: error });
      await unlink(path).catch(() => undefined);
    }
  }
  throw new Error(`Could not take the export lock in ${outDir}.`);
}
