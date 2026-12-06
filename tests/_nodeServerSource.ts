import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

/**
 * Source of the node generation path for tests that pin textual contracts. Since P4a the
 * route (lib/nodeGeneration.ts) is a thin adapter and the work lives in lib/engine/, so a
 * contract about "the node path" reads all of them. `engineFile` selects one engine module.
 */
export function engineFile(name: string): string {
  return read(`lib/engine/${name}`);
}

export function nodeServerSource(): string {
  const engine = readdirSync(join(root, "lib", "engine")).filter((name) => name.endsWith(".ts")).sort();
  return [read("lib/nodeGeneration.ts"), ...engine.map((name) => read(`lib/engine/${name}`))].join("\n");
}
