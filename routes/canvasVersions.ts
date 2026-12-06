import express, { type Express, type Request, type Response } from "express";
import {
  createCanvasVersion,
  recordCanvasAnnotationBake,
  revertCanvasAnnotations,
  updateCanvasVersion,
} from "../lib/canvasVersionStore.js";

import { errInfo } from "../lib/errInfo.js";
import { parseRetouchBake } from "../shared/retouchBake.js";
import { requireRuntimeContext, type RouteRuntimeContext } from "../lib/runtimeContext.js";
function decodeHeader(value: unknown): string | null {
  if (typeof value !== "string" || !value) return null;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function getRequestBuffer(req: Request): Buffer {
  return Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
}

function getPrompt(req: Request): string | null {
  return decodeHeader(req.headers["x-imggen2-canvas-prompt"]);
}

function getRetouchBake(req: Request) {
  const value = req.headers["x-imggen2-retouch-bake"];
  if (value === undefined) return undefined;
  try {
    if (typeof value !== "string" || value.length > 2048) throw new TypeError("Invalid retouch header");
    return parseRetouchBake(JSON.parse(decodeURIComponent(value)));
  } catch {
    throw Object.assign(new Error("Invalid retouch bake metadata"), { status: 400, code: "INVALID_RETOUCH_BAKE" });
  }
}

export function registerCanvasVersionRoutes(app: Express, ctxRaw: RouteRuntimeContext) {
  const ctx = requireRuntimeContext(ctxRaw);
  const rawPng = express.raw({ type: "image/png", limit: ctx.config.limits.canvasVersionMaxBytes });

  app.post("/api/canvas-versions", rawPng, async (req: Request, res: Response) => {
    try {
      const sourceFilename =
        typeof req.query.sourceFilename === "string"
          ? req.query.sourceFilename
          : decodeHeader(req.headers["x-imggen2-canvas-source-filename"]);
      const item = await createCanvasVersion(ctx, {
        sourceFilename,
        prompt: getPrompt(req),
        buffer: getRequestBuffer(req),
        retouchBake: getRetouchBake(req),
      });
      res.status(201).json({ item });
    } catch (e) {
      const err = errInfo(e);
      res.status(err.status || 500).json({
        error: err.message,
        code: err.code || "CANVAS_VERSION_SAVE_FAILED",
      });
    }
  });

  app.put("/api/canvas-versions/:filename", rawPng, async (req: Request<{ filename: string }>, res: Response) => {
    try {
      const filename = req.params.filename;
      const sourceFilename =
        typeof req.query.sourceFilename === "string"
          ? req.query.sourceFilename
          : decodeHeader(req.headers["x-imggen2-canvas-source-filename"]);
      const item = await updateCanvasVersion(ctx, filename, {
        sourceFilename,
        prompt: getPrompt(req),
        buffer: getRequestBuffer(req),
        pixelEdited: req.headers["x-imggen2-canvas-pixel-edited"] === "true",
      });
      res.json({ item });
    } catch (e) {
      const err = errInfo(e);
      res.status(err.status || 500).json({
        error: err.message,
        code: err.code || "CANVAS_VERSION_SAVE_FAILED",
      });
    }
  });

  app.put("/api/canvas-versions/:filename/annotation-bake", express.json({ limit: ctx.config.server.bodyLimit }), async (req, res) => {
    try {
      const item = await recordCanvasAnnotationBake(
        ctx,
        req.params.filename,
        req.body?.snapshot,
        req.body?.annotationOnly === true,
      );
      res.json({ item });
    } catch (e) {
      const err = errInfo(e);
      res.status(err.status || 500).json({ error: err.message, code: err.code || "CANVAS_ANNOTATION_BAKE_FAILED" });
    }
  });

  app.post("/api/canvas-versions/:filename/revert-annotations", async (req, res) => {
    try {
      res.json(await revertCanvasAnnotations(ctx, req.params.filename));
    } catch (e) {
      const err = errInfo(e);
      res.status(err.status || 500).json({ error: err.message, code: err.code || "CANVAS_ANNOTATION_REVERT_FAILED" });
    }
  });
}
