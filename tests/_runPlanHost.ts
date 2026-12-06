import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build, stop } from "esbuild";

/** The confirmation host (ConfirmHost) rendered to markup while no ask is open, against a stand-in store. */
const root = fileURLToPath(new URL("../", import.meta.url));

export async function ConfirmHostProbe(): Promise<string> {
  try {
    const result = await build({
      stdin: { resolveDir: root, loader: "tsx", contents: `
        import { createElement } from "react";
        import { renderToStaticMarkup } from "react-dom/server";
        import { ConfirmHost } from "./ui/src/components/run-plan/ConfirmHost.tsx";
        export const renderHost = () => renderToStaticMarkup(createElement(ConfirmHost));` },
      bundle: true, write: false, platform: "node", format: "cjs", logLevel: "silent", jsx: "automatic", loader: { ".css": "empty" },
      nodePaths: [fileURLToPath(new URL("../ui/node_modules", import.meta.url))],
      define: { "process.env.NODE_ENV": '"production"' },
      plugins: [{ name: "store-stand-in", setup(b) {
        b.onResolve({ filter: /store\/useAppStore$/ }, () => ({ path: "stand-in", namespace: "stand-in" }));
        b.onLoad({ filter: /.*/, namespace: "stand-in" }, () => ({ loader: "js", contents: `
          const state = { locale: "ko", openHoldCenter() {} };
          export const useAppStore = Object.assign((select) => select(state), { getState: () => state });` }));
      } }],
    });
    const dir = mkdtempSync(join(tmpdir(), "imggen2-plan-host-"));
    try {
      const file = join(dir, "host.cjs");
      writeFileSync(file, result.outputFiles[0]!.text);
      return (createRequire(import.meta.url)(file) as { renderHost(): string }).renderHost();
    } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
  } finally { await stop(); }
}
