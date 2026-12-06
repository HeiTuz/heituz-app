import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const RESULTS_DIRS = ["ui/src/components/library", "ui/src/components/gallery"];

/**
 * The source of the library's results tab (the former gallery modal): the files of `components/library` and the gallery
 * parts it is built from. Contracts that used to read `GalleryModal.tsx` read this instead, so they pin the same code
 * wherever it sits among those files.
 */
export function readLibraryResultsSource() {
  return RESULTS_DIRS.flatMap((dir) =>
    readdirSync(join(root, dir)).filter((name) => /\.(ts|tsx)$/.test(name)).sort()
      .map((name) => readFileSync(join(root, dir, name), "utf8")),
  ).join("\n");
}

/** One file of the results tab, for the contracts that pin where a piece lives. */
export function readLibraryFile(name) {
  return readFileSync(join(root, "ui/src/components/library", name), "utf8");
}
