import { readFile, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { Express, Response } from "express";
import { BUILT_IN_TEMPLATES } from "../shared/index.js";
import { findResultByFilename, findResultBySha256, getRun } from "../lib/engine/ledger.js";
import { getRunCore } from "../lib/engine/service.js";
import { logError } from "../lib/logger.js";
import { requireRuntimeContext, type RouteRuntimeContext } from "../lib/runtimeContext.js";

/**
 * What a stored result can tell about itself, and how a stored result is named as a reference.
 *
 *   GET /api/run-templates                       the built-in templates and the parameters each one exposes
 *   GET /api/results/:filename/bindings          where a result came from: run, workflow hash, template@version, bindings
 *   GET /api/results/by-sha/:sha256              the stored result with this content hash (what `{ result: sha256 }` refers to)
 *
 * A form uses the second to be filled with the values that made a result; the third lets the app show what a reference
 * `{ result: sha256 }` resolves to. Neither reads bytes the caller names by path: the file name is a plain name inside
 * the generated directory, anything else is refused.
 */

const SHA256 = /^[0-9a-f]{64}$/;
const CONTROL_OR_SEPARATOR = /[\u0000-\u001f\u007f/\\]/;

/**
 * A plain result name: one path segment of any script (the library names files after their prompt), never a path. Separators,
 * NUL and other control characters, `..`, a leading dot and the `.json` of a sidecar are refused.
 */
function plainName(name: string): boolean {
  return name.length > 0 && Buffer.byteLength(name) <= 255 && !CONTROL_OR_SEPARATOR.test(name) && !name.includes("..")
    && !name.startsWith(".") && !name.toLowerCase().endsWith(".json");
}

/** The file of a result inside the generated directory, or null when the name would leave it. */
function resultPath(dir: string, name: string): string | null {
  const path = resolve(dir, name);
  return dirname(path) === resolve(dir) ? path : null;
}

function notFound(res: Response, message: string): void {
  res.status(404).json({ error: { code: "RESULT_NOT_FOUND", message } });
}

interface ResultOrigin {
  readonly runId: string | null;
  readonly workflowHash: string | null;
  readonly template: string | null;
  readonly bindings: Readonly<Record<string, unknown>> | null;
}

const text = (value: unknown): string | null => (typeof value === "string" && value ? value : null);

/** The origin the sidecar records, if it records one (older results and results of other routes do not). */
function originFromSidecar(sidecar: unknown): ResultOrigin | null {
  if (typeof sidecar !== "object" || sidecar === null) return null;
  const run = (sidecar as { run?: unknown }).run;
  if (typeof run !== "object" || run === null) return null;
  const record = run as Record<string, unknown>;
  const bindings = typeof record.bindings === "object" && record.bindings !== null && !Array.isArray(record.bindings)
    ? record.bindings as Record<string, unknown> : null;
  return { runId: text(record.runId), workflowHash: text(record.workflowHash), template: text(record.template), bindings };
}

export interface UnresolvedReference { readonly sha256: string; readonly bytes: number | null }

/**
 * The bindings a form can be filled with again. A run records an uploaded reference by digest, never as bytes, and a form takes
 * bytes or a stored result. A digest that names a stored result still in the library is turned back into `{ result }`; one that does
 * not (an image the user picked from disk) cannot be restored from here and is reported, so the form asks for it again.
 */
async function replayable(dir: string, bindings: Readonly<Record<string, unknown>> | null): Promise<{ bindings: Record<string, unknown> | null; unresolvedReferences: UnresolvedReference[] }> {
  if (!bindings) return { bindings: null, unresolvedReferences: [] };
  const out: Record<string, unknown> = { ...bindings };
  const unresolved: UnresolvedReference[] = [];
  if (Array.isArray(bindings.references)) {
    const kept: unknown[] = [];
    for (const ref of bindings.references as unknown[]) {
      const entry = typeof ref === "object" && ref !== null ? ref as { result?: unknown; sha256?: unknown; bytes?: unknown } : {};
      if (typeof entry.result === "string" && SHA256.test(entry.result)) { kept.push({ result: entry.result }); continue; }
      const sha = typeof entry.sha256 === "string" && SHA256.test(entry.sha256) ? entry.sha256 : null;
      const found = sha ? findResultBySha256(getRunCore().db, sha) : null;
      const file = found && plainName(found.filename) ? resultPath(dir, found.filename) : null;
      if (sha && file && (await stat(file).catch(() => null))?.isFile()) kept.push({ result: sha });
      else if (sha) unresolved.push({ sha256: sha, bytes: typeof entry.bytes === "number" ? entry.bytes : null });
    }
    out.references = kept;
  }
  return { bindings: out, unresolvedReferences: unresolved };
}

export function registerResultRoutes(app: Express, ctxRaw: RouteRuntimeContext) {
  const ctx = requireRuntimeContext(ctxRaw);
  const dir = ctx.config.storage.generatedDir;

  app.get("/api/run-templates", (_req, res) => {
    res.json({ templates: BUILT_IN_TEMPLATES.map(({ id, version, title, exposed }) => ({ id, version, title, exposed })) });
  });

  app.get("/api/results/by-sha/:sha256", async (req, res) => {
    try {
      const sha = String(req.params.sha256).toLowerCase();
      if (!SHA256.test(sha)) { res.status(400).json({ error: { code: "RESULT_SHA_INVALID", message: "sha256 must be 64 hex digits" } }); return; }
      const found = findResultBySha256(getRunCore().db, sha);
      const attempt = found?.attempt ?? null;
      const filename = found?.filename ?? null;
      if (!attempt || !filename || !plainName(filename)) { notFound(res, "No stored result has this hash"); return; }
      const path = resultPath(dir, filename);
      const info = path ? await stat(path).catch(() => null) : null;
      if (!info?.isFile()) { notFound(res, "The result file is no longer in the library"); return; }
      res.json({ sha256: sha, filename, url: `/generated/${encodeURIComponent(filename)}`, bytes: info.size, runId: attempt.runId });
    } catch (error) {
      logError("engine", "result_by_sha_failed", error);
      res.status(500).json({ error: { code: "RESULT_LOOKUP_FAILED", message: "The result could not be looked up" } });
    }
  });

  app.get("/api/results/:filename/bindings", async (req, res) => {
    try {
      const filename = String(req.params.filename);
      if (!plainName(filename)) { res.status(400).json({ error: { code: "RESULT_NAME_UNSAFE", message: "Not a result file name" } }); return; }
      const path = resultPath(dir, filename);
      const image = path ? await stat(path).catch(() => null) : null;
      if (!path || !image?.isFile()) { notFound(res, "No such result"); return; }
      // A sidecar that is missing or cannot be read is the same as one with no origin: the ledger is asked.
      const sidecar = await readFile(`${path}.json`, "utf8").then((raw) => JSON.parse(raw) as unknown).catch(() => null);
      let origin = originFromSidecar(sidecar);
      let source: "sidecar" | "ledger" = "sidecar";
      if (!origin) {
        const core = getRunCore();
        const attempt = findResultByFilename(core.db, filename);
        const run = attempt ? getRun(core.db, attempt.runId) : null;
        if (!attempt || !run) { notFound(res, "This result does not record where it came from"); return; }
        const provenance = run.plan.provenance;
        origin = { runId: run.id, workflowHash: provenance?.workflowHash ?? null,
          template: provenance?.template ? `${provenance.template.id}@${provenance.template.version}` : null, bindings: provenance?.bindings ?? null };
        source = "ledger";
      }
      const restored = await replayable(dir, origin.bindings);
      res.json({ filename, source, ...origin, bindings: restored.bindings, unresolvedReferences: restored.unresolvedReferences });
    } catch (error) {
      logError("engine", "result_bindings_failed", error);
      res.status(500).json({ error: { code: "RESULT_LOOKUP_FAILED", message: "The result could not be looked up" } });
    }
  });
}
