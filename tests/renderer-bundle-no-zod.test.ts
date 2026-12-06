import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { build, stop } from "esbuild";

/**
 * The renderer never ships zod: the create form keeps its own list of template keys instead of
 * importing the template module. shared-boundary.test.ts follows the imports; this builds what the form really pulls in, and
 * reads the vite build when there is one, and looks for what zod leaves in a bundle.
 */

const ZOD_MARKERS = /ZodError|ZodType|invalid_type|ZodString|zod\/v4/;
const root = process.cwd();

test("the create form's own modules bundle without zod", async () => {
  try {
    const result = await build({
      stdin: { resolveDir: root, loader: "tsx", contents: `
        export * from "./ui/src/components/classic/CreateWorkspace.tsx";
        export * from "./ui/src/store/storeFormRun.ts";
        export * from "./ui/src/lib/basicImageForm.ts";
        export * from "./ui/src/lib/templateHolds.ts";
        export * from "./ui/src/lib/api-template-runs.ts";` },
      bundle: true, write: false, platform: "browser", format: "esm", logLevel: "silent", jsx: "automatic",
      nodePaths: [join(root, "ui/node_modules")], loader: { ".css": "empty", ".svg": "dataurl", ".png": "dataurl", ".woff2": "dataurl" },
      define: { "import.meta.env": '{"DEV":false,"PROD":true,"MODE":"production","BASE_URL":"/"}', "process.env.NODE_ENV": '"production"' },
    });
    const text = result.outputFiles[0]!.text;
    assert.ok(text.includes("basic-image"), "the form really is in the bundle the check reads");
    assert.equal(ZOD_MARKERS.test(text), false, "zod must not reach the renderer through the form");
  } finally { await stop(); }
});

test("the marker check does see zod in a bundle that has it", async () => {
  try {
    const result = await build({ entryPoints: [join(root, "shared/workflow/templates.ts")], bundle: true, write: false, format: "esm", platform: "node", logLevel: "silent" });
    assert.equal(ZOD_MARKERS.test(result.outputFiles[0]!.text), true);
  } finally { await stop(); }
});

test("a vite build of the renderer, when one is there, has no zod either", () => {
  const assets = join(root, "ui/dist/assets");
  if (!existsSync(assets)) return;
  for (const file of readdirSync(assets).filter((name) => name.endsWith(".js"))) {
    assert.equal(ZOD_MARKERS.test(readFileSync(join(assets, file), "utf8")), false, `${file} contains zod`);
  }
});
