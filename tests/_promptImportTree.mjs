import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const DIR = "ui/src/components/promptImport";

/** The import dialog's hooks and parts live one level below what readSourceTree follows from PromptImportDialog.tsx, so the contract tests add them here. */
export function readPromptImportDir() {
  const dir = join(process.cwd(), DIR);
  return readdirSync(dir)
    .sort()
    .map((name) => readFileSync(join(dir, name), "utf8"))
    .join("\n");
}
