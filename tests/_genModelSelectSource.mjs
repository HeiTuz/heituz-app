import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();

/**
 * The generation selector is one component plus the modules split out of it (row builders, the
 * selection handlers). Source-shape contracts about "the selector" read them together, so moving a function between those
 * files does not change what is asserted.
 */
const FILES = [
  "ui/src/components/GenProviderModelSelect.tsx",
  "ui/src/components/genModelSelect/GenSelects.tsx",
  "ui/src/components/genModelSelect/ModelSelectNotice.tsx",
  "ui/src/components/genModelSelect/selectionHandlers.ts",
  "ui/src/components/genModelSelect/selectorRows.ts",
  "ui/src/components/genModelSelect/useGenSelection.ts",
  "ui/src/components/genModelSelect/useSelectorState.ts",
  "ui/src/lib/laneRows.ts",
  "ui/src/lib/modelRows.ts",
];

export function readGenModelSelectSource() {
  return FILES.map((path) => readFileSync(join(root, path), "utf8")).join("\n");
}
