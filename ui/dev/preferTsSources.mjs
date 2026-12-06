import { realpathSync, statSync } from "node:fs";
import { dirname, extname, isAbsolute, resolve, sep } from "node:path";

const JS_TO_TS = new Map([[".js", ".ts"], [".mjs", ".mts"], [".jsx", ".tsx"]]);
const BARE_CANDIDATES = [".ts", ".tsx", ".mts", "/index.ts", "/index.tsx"];

const isFile = (path) => {
  try { return statSync(path).isFile(); } catch { return false; }
};
const inside = (path, root) => path.startsWith(root + sep);

/**
 * `npm run build:server` (tsc) emits gitignored `.js` next to the server-shared `.ts` sources
 * (`lib/`, `shared/`, ...) that the UI also imports (for example `../../../lib/fal/size`). Vite resolves
 * an extensionless import, and an explicit `./x.js` import between two of those files, to the `.js` first,
 * so a stale emit hides new exports and `ui:build` fails with "<name> is not exported by .../size.js".
 * This plugin resolves relative imports that land in the repo root outside `ui/` to the `.ts` source
 * whenever one exists. The `.js` emit is never the UI's input.
 */
export function preferTsSources() {
  let uiRoot = "";
  let repoRoot = "";
  return {
    name: "imggen2-prefer-ts-sources",
    enforce: "pre",
    configResolved(config) {
      // Vite hands plugins real (symlink-resolved) importer paths, so compare against the real root.
      uiRoot = realpathSync(resolve(config.root));
      repoRoot = dirname(uiRoot);
    },
    resolveId(source, importer) {
      if (!importer || !source.startsWith(".")) return null;
      const importerPath = importer.split("?")[0];
      if (!isAbsolute(importerPath) || importerPath.includes(`${sep}node_modules${sep}`)) return null;
      const base = resolve(dirname(importerPath), source.split("?")[0]);
      if (!inside(base, repoRoot) || inside(base, uiRoot) || base.includes(`${sep}node_modules${sep}`)) return null;
      const ext = extname(base);
      const tsExt = JS_TO_TS.get(ext);
      const candidates = tsExt
        ? [base.slice(0, -ext.length) + tsExt]
        : BARE_CANDIDATES.map((suffix) => base + suffix.replace("/", sep));
      return candidates.find(isFile) ?? null;
    },
  };
}
