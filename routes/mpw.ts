import { MPW_MODELS } from "../lib/promptBuilder/constants.js";
import type { Express } from "express";
import type { RouteRuntimeContext } from "../lib/runtimeContext.js";
import { MpwError, MpwService } from "../lib/mpw/service.js";
import { parseMpwRequestOptions } from "../lib/mpw/targetResolve.js";
import { offlinePreviewEnabled } from "../lib/offlinePreview.js";
import { createImggen2MpwService, grokAccountReady, imggen2MpwDefaultModel } from "../lib/mpw/imggen2-enhancer.js";
import { createLazyInstalledClaudeEnhancer, DEFAULT_CLAUDE_MPW_MODEL, CLAUDE_MPW_MODELS } from "../lib/mpw/installed-claude.js";
import { readMpwBundleStatus } from "../lib/mpw/bundle-status.js";
import { registerMpwBundleRoutes } from "./mpw-bundle.js";

// Status verifies the text agent account through its official readiness interface; no model request.
export function registerMpwRoutes(app: Express, ctx: RouteRuntimeContext) {
  const offline = offlinePreviewEnabled();
  const service = offline ? new MpwService() : ctx.mpwService ?? createImggen2MpwService(ctx, undefined, undefined, createLazyInstalledClaudeEnhancer(), grokAccountReady(ctx));
  app.get("/api/mpw/status", async (_req, res) => {
    const connected = offline ? { codex: false, claude: false, grok: false } : await service.readyConnected();
    res.json({ connected, offline, bundle: await readMpwBundleStatus(),
      defaults: { codex: connected.codex && !ctx.mpwService ? imggen2MpwDefaultModel(ctx) : "", claude: connected.claude ? DEFAULT_CLAUDE_MPW_MODEL : "", grok: connected.grok && !ctx.mpwService ? imggen2MpwDefaultModel(ctx, 'grok') : '' },
      models: { codex: connected.codex ? [...MPW_MODELS.oauth] : [], claude: connected.claude ? [...CLAUDE_MPW_MODELS] : [], grok: connected.grok ? [...MPW_MODELS.grok] : [] },
      claudeAuthVerified: connected.claude && !ctx.mpwService,
    });
  });
  registerMpwBundleRoutes(app, offline);
  app.post("/api/mpw/prepare", async (req, res) => {
    if (offline) return res.status(503).json({ error: { code: "MPW_DISCONNECTED", message: "MPW 연결을 사용할 수 없습니다." } });
    const controller = new AbortController();
    const cancel = () => { if (!res.writableEnded) controller.abort(); };
    res.on("close", cancel);
    try {
      const body = req.body as { input?: unknown; engine?: unknown; model?: unknown; references?: unknown; target?: unknown; variation?: unknown };
      if (body?.engine !== "codex" && body?.engine !== "claude" && body?.engine !== 'grok') throw new MpwError("MPW_MODEL_REQUIRED", "프롬프트 모델 설정을 확인하세요.");
      const model = body.model === "" || body.model === undefined
        ? (!ctx.mpwService && body.engine !== 'claude' ? imggen2MpwDefaultModel(ctx, body.engine) : body.engine === "claude" ? DEFAULT_CLAUDE_MPW_MODEL : "") : body.model;
      const finalPrompt = await service.prepare(body.input as string, true, { engine: body.engine, model: model as string }, controller.signal, body.references, parseMpwRequestOptions(body));
      if (!controller.signal.aborted) res.json({ finalPrompt });
    } catch (error) {
      if (controller.signal.aborted) return;
      const failure = error instanceof MpwError ? error : new MpwError("MPW_FAILED", "프롬프트 향상에 실패했습니다.");
      res.status(failure.code === "MPW_DISCONNECTED" ? 503 : 400).json({ error: { code: failure.code, message: failure.message } });
    } finally { res.off("close", cancel); }
  });
}
