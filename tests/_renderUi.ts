import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build, stop, type Plugin } from "esbuild";

/**
 * Renders UI modules to markup in plain Node. The entry source is bundled with a small stand-in for the app store, so a test
 * sets exactly the state a component reads and nothing else runs (no effects, no requests). What the store itself does is
 * tested against the real store elsewhere.
 */

const root = fileURLToPath(new URL("../", import.meta.url));

/** The store fields the stand-in starts with. A test changes them through `setStandInState` in the entry source. */
const STAND_IN = `
  const state = {
    locale: "ko", uiMode: "home", settingsOpen: false, holdCenterOpen: false, classicHolds: [], graphNodes: [], graphEdges: [], provider: "oauth",
    openHoldCenter() { state.holdCenterOpen = true; }, closeHoldCenter() { state.holdCenterOpen = false; },
    reconcileClassicHold() {}, generateClassicAnew() {}, reconcileNodeHold() {}, generateNodeAnew() {},
  };
  export const useAppStore = Object.assign((select) => select(state), { getState: () => state, subscribe: () => () => {} });`;

/** `buildEnv` is what `import.meta.env` is in the bundle: `{}` is a product build, `{"DEV":true}` a development build. */
export async function loadUiModule<T>(entry: string, extraPlugins: Plugin[] = [], buildEnv = "{}"): Promise<T> {
  try {
    const result = await build({
      stdin: { resolveDir: root, loader: "tsx", contents: entry },
      bundle: true, write: false, platform: "node", format: "cjs", logLevel: "silent", jsx: "automatic",
      nodePaths: [fileURLToPath(new URL("../ui/node_modules", import.meta.url))],
      define: { "process.env.NODE_ENV": '"production"', "import.meta.env": buildEnv },
      plugins: [{ name: "store-stand-in", setup(b) {
        b.onResolve({ filter: /store\/useAppStore$/ }, () => ({ path: "stand-in", namespace: "stand-in" }));
        b.onLoad({ filter: /.*/, namespace: "stand-in" }, () => ({ loader: "js", contents: STAND_IN }));
      } }, { name: "css-stand-in", setup(b) {
        // A component that imports its stylesheet renders the same markup without it: the stylesheet is the build's concern.
        b.onResolve({ filter: /\.css$/ }, (args) => ({ path: args.path, namespace: "css-stand-in" }));
        b.onLoad({ filter: /.*/, namespace: "css-stand-in" }, () => ({ loader: "js", contents: "" }));
      } }, ...extraPlugins],
    });
    const dir = mkdtempSync(join(tmpdir(), "imggen2-render-"));
    try {
      const file = join(dir, "module.cjs");
      writeFileSync(file, result.outputFiles[0]!.text);
      return createRequire(import.meta.url)(file) as T;
    } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
  } finally { await stop(); }
}
