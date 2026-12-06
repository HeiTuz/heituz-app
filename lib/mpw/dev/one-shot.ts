import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import type { Request, Response } from "express";
import { config } from "../../../config.js";
import { runNodeGeneration } from "../../nodeGeneration.js";
import { getHistoryIndex } from "../../historyIndex.js";
import { loadNodeMeta } from "../../nodeStore.js";
import { requireRuntimeContext } from "../../runtimeContext.js";
import type { MpwService } from "../service.js";

type Options = { dataRoot: string; requestId: string; input: string; mpwModel: string; imageModel: string; mpwService: MpwService; imageTransport: (init: RequestInit) => Promise<globalThis.Response> };

/** Developer entry only, in its own process/profile. Never registered in the preview app. */
export async function runOneShotCodex(options: Options) {
  const { requestId, dataRoot, mpwService } = options;
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(requestId) || !options.mpwModel || !options.imageModel) throw new Error("Explicit request and models required");
  if (typeof options.imageTransport !== "function") throw new Error("Official CLI image transport required");
  if (process.env.IMGGEN2_OFFLINE_PREVIEW !== "1" || !resolve(config.storage.dbPath).startsWith(resolve(dataRoot) + sep)) throw new Error("Isolated one-shot process/profile required");
  await mkdir(dataRoot, { recursive: true, mode: 0o700 });
  const marker = join(dataRoot, `${requestId}.json`);
  // Claim before either invocation. Existing completed/failed/unknown IDs never replay.
  await writeFile(marker, JSON.stringify({ requestId, status: "unknown", phase: "mpw-starting", mpwServiceCalls: 1, imageTransportCalls: 0 }), { flag: "wx", mode: 0o600 });
  const generatedDir = join(dataRoot, "generated");
  const ctx = requireRuntimeContext({ rootDir: process.cwd(), oauthTransport: "native", oauthReadyState: "ready",
    singleCodexAttempt: { remaining: 1 }, singleCodexImage: async init => {
      await writeFile(marker, JSON.stringify({ requestId, status: "unknown", phase: "image-starting", mpwServiceCalls: 1, imageTransportCalls: 1 }), { mode: 0o600 });
      return options.imageTransport(init);
    }, config: { storage: { generatedDir },
      oauth: { rateLimitRetry: config.oauth.rateLimitRetry } } });
  const prompt = await mpwService.prepare(options.input, true, { engine: "codex", model: options.mpwModel });
  await writeFile(join(dataRoot, `${requestId}.mpw-final.json`), JSON.stringify({ finalPrompt: prompt, requestedWriterModel: options.mpwModel, mpwServiceCalls: 1 }), { flag: "wx", mode: 0o600 });
  const result = await generateOnce(ctx, requestId, prompt, options.imageModel);
  const meta = await loadNodeMeta(ctx.rootDir, result.nodeId, "png", generatedDir);
  const { rows } = await getHistoryIndex(generatedDir);
  const history = rows.find(row => row.requestId === requestId && row.filename === result.filename);
  if (!meta || !history || meta.prompt !== prompt || history.prompt !== prompt) throw new Error("Saved result verification failed; do not replay");
  await readFile(join(generatedDir, result.filename));
  const summary = { requestId, status: "completed", nodeId: result.nodeId, filename: result.filename, historyVerified: true,
    mpwServiceCalls: 1, imageTransportCalls: 1, sdkRetriesDisabled: false };
  await writeFile(marker, JSON.stringify(summary), { mode: 0o600 });
  return summary;
}

async function generateOnce(ctx: ReturnType<typeof requireRuntimeContext>, requestId: string, prompt: string, model: string) {
  let status = 200, payload: { nodeId?: string; filename?: string; error?: unknown } = {};
  const response = { writableEnded: false, headersSent: false, destroyed: false,
    status(value: number) { status = value; return this; },
    setHeader() {}, json(value: typeof payload) { payload = value; this.writableEnded = true; return this; } };
  await runNodeGeneration({ id: requestId, headers: {}, body: { requestId, prompt, provider: "oauth", model,
    mode: "direct", sizeNudge: false, quality: "medium", size: "1024x1024", format: "png", moderation: "low",
    searchMode: "off", webSearchEnabled: false, parentNodeId: null, references: [], async: false } } as unknown as Request,
  response as unknown as Response, ctx);
  if (status !== 200 || !payload.nodeId || !payload.filename) throw new Error(`One-shot generation stopped (${status}); do not replay`);
  return { nodeId: payload.nodeId, filename: payload.filename };
}
