import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build, stop } from "esbuild";
import type { ConfirmDialogModel } from "../ui/src/lib/runPlanDialogModel.ts";

/**
 * The plan dialog (RunPlanDialog, on the Modal primitive) rendered to markup against a small stand-in for the app store, for the tests that read what
 * the dialog says. Plain markup is read through `buttonsOf`, because the primitive's button wraps its label in spans.
 */
const root = fileURLToPath(new URL("../", import.meta.url));

export type RenderDialog = (locale: string, model: ConfirmDialogModel, options?: { readonly withHoldsHandler?: boolean }) => string;

export async function dialogRenderer(): Promise<RenderDialog> {
  try {
    const result = await build({
      stdin: { resolveDir: root, loader: "tsx", contents: `
        import { createElement } from "react";
        import { renderToStaticMarkup } from "react-dom/server";
        import { RunPlanDialog } from "./ui/src/components/run-plan/RunPlanDialog.tsx";
        import { useAppStore } from "./ui/src/store/useAppStore";
        export function render(locale, model, handler) {
          Object.assign(useAppStore.getState(), { locale });
          return renderToStaticMarkup(createElement(RunPlanDialog, { model, onSettle() {}, onOpenHolds: handler ? () => {} : undefined }));
        }` },
      bundle: true, write: false, platform: "node", format: "cjs", logLevel: "silent", jsx: "automatic",
      nodePaths: [fileURLToPath(new URL("../ui/node_modules", import.meta.url))],
      define: { "process.env.NODE_ENV": '"production"' },
      loader: { ".css": "empty" },
      plugins: [{ name: "store-stand-in", setup(b) {
        b.onResolve({ filter: /store\/useAppStore$/ }, () => ({ path: "stand-in", namespace: "stand-in" }));
        b.onLoad({ filter: /.*/, namespace: "stand-in" }, () => ({ loader: "js", contents: `
          const state = { locale: "ko" };
          export const useAppStore = Object.assign((select) => select(state), { getState: () => state });` }));
      } }],
    });
    const dir = mkdtempSync(join(tmpdir(), "imggen2-plan-render-"));
    try {
      const file = join(dir, "dialog.cjs");
      writeFileSync(file, result.outputFiles[0]!.text);
      const module = createRequire(import.meta.url)(file) as { render: (locale: string, model: unknown, handler: boolean) => string };
      return (locale, model, options = {}) => module.render(locale, model, options.withHoldsHandler === true);
    } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
  } finally { await stop(); }
}

export interface ButtonView {
  /** The whole opening tag, to read attributes from. */
  readonly tag: string;
  /** The visible text, tags stripped and spaces squeezed. */
  readonly text: string;
}

/** Every `<button>` of the markup, in order. */
export function buttonsOf(html: string): ButtonView[] {
  return [...html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)].map((match) => ({
    tag: `<button${match[1]}>`, text: (match[2] ?? "").replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim(),
  }));
}

/** The visible text of the markup: tags stripped, spaces squeezed. */
export const textOf = (html: string): string => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
