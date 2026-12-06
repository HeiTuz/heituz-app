import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Express, NextFunction, Request, Response } from "express";
import { logWarn } from "../lib/logger.js";
import { isProductBuild, productRouteVerdict, readDistribution } from "../lib/productBoundary.js";
import { requireRuntimeContext, type RouteRuntimeContext, type RuntimeContext } from "../lib/runtimeContext.js";

export function registerProductBoundaryRoutes(app: Express, ctxRaw: RouteRuntimeContext): void {
  const ctx = requireRuntimeContext(ctxRaw);
  if (!isProductBuild(ctx)) return;
  app.use((req: Request, res: Response, next: NextFunction) => {
    const refusal = productRouteVerdict({ method: req.method, path: req.path, body: req.body });
    if (!refusal) return next();
    const { code, message, status } = refusal.verdict;
    logWarn("product", "boundary:refused", { method: req.method, path: req.path, code });
    const body = refusal.shape === "nested" ? { error: { code, message }, code } : { ok: false, error: message, code, status };
    res.status(status).json(body);
  });
}

// The name is mirrored by ui/src/lib/productBoundaryPage.ts (the server build cannot import ui); a test ties them.
const PRODUCT_BOUNDARY_META = "imggen2-boundary";

// A development tree running at the product boundary serves the development UI bundle; the meta tag narrows it to the product screens.
export function registerProductBoundaryPage(app: Express, ctx: Pick<RuntimeContext, "distribution" | "rootDir">, setHeaders: (res: Response, filePath: string) => void): void {
  if (!isProductBuild(ctx) || readDistribution(ctx.rootDir, {}) !== "development") return;
  const indexPath = join(ctx.rootDir, "ui", "dist", "index.html");
  app.get(["/", "/index.html"], async (_req: Request, res: Response, next: NextFunction) => {
    let html: string;
    try { html = await readFile(indexPath, "utf8"); } catch { return next(); }
    setHeaders(res, indexPath);
    res.type("html").send(html.replace("<head>", `<head><meta name="${PRODUCT_BOUNDARY_META}" content="product">`));
  });
}
