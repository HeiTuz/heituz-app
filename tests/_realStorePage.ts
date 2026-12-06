import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build, stop } from "esbuild";

/**
 * Draws UI modules to markup in plain Node from the real app store (not a stand-in): a test sets the store's state and reads what
 * the screen would say. The store reads `localStorage` and `window` when it is built, so they get small stand-ins first. Server
 * rendering reads a store's initial state, so a test changes that object (`useAppStore.getInitialState()`).
 *
 * `buildEnv` is what `import.meta.env` is in the bundle: `{}` is a product build, `{"DEV":true}` a development build.
 */

const root = fileURLToPath(new URL("../", import.meta.url));

function installBrowserGlobals(): void {
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, String(value)); },
    removeItem: (key: string) => { values.delete(key); }, clear: () => values.clear(), key: (index: number) => [...values.keys()][index] ?? null,
    get length() { return values.size; } };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, writable: true, value: storage });
  Object.defineProperty(globalThis, "window", { configurable: true, writable: true,
    value: Object.assign(new EventTarget(), { localStorage: storage, location: new URL("http://app.invalid/") }) });
  // The astryx modules of the ui layer read a frame callback when they load (feature detection). Nothing is drawn here, so a frame never comes.
  Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, writable: true, value: () => 0 });
  Object.defineProperty(globalThis, "cancelAnimationFrame", { configurable: true, writable: true, value: () => undefined });
}

export async function loadRealStorePage<T>(entry: string, buildEnv = "{}"): Promise<T> {
  try {
    const result = await build({
      stdin: { resolveDir: root, loader: "tsx", contents: entry },
      bundle: true, write: false, platform: "node", format: "cjs", logLevel: "silent", jsx: "automatic",
      nodePaths: [fileURLToPath(new URL("../ui/node_modules", import.meta.url))],
      define: { "process.env.NODE_ENV": '"production"', "import.meta.env": buildEnv },
      // The ui layer imports its stylesheets (the build's concern, not the markup's).
      loader: { ".css": "empty" },
    });
    installBrowserGlobals();
    const dir = mkdtempSync(join(tmpdir(), "imggen2-real-store-"));
    try {
      const file = join(dir, "page.cjs");
      writeFileSync(file, result.outputFiles[0]!.text);
      return createRequire(import.meta.url)(file) as T;
    } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
  } finally { await stop(); }
}
