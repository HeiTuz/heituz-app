import type { Express, Request, Response } from "express";
import { z } from "zod";
import { KakaoBridge } from "../lib/kakaotalkBridge.js";
import { KakaoCli, KakaoError, kakaoId } from "../lib/kakaotalkCli.js";
import { KakaoStore } from "../lib/kakaotalkStore.js";
import { createKakaoAgent } from "../lib/kakaotalkAgent.js";
import { requireRuntimeContext, type RouteRuntimeContext } from "../lib/runtimeContext.js";

const connectBody = z.object({ chatId: kakaoId, sessionId: z.string().min(1).optional() }).strict();

/** Same boundary as the agent MCP routes: KakaoTalk holds the user's own account, so LAN callers are refused whatever their token. */
const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

function localOnly(req: Request, res: Response): boolean {
  if (LOOPBACK.has(req.socket.remoteAddress ?? "")) return true;
  res.status(403).json({ error: { code: "KAKAOTALK_LOCAL_ONLY", message: "KakaoTalk is used only on the computer that runs HeiTuz" } });
  return false;
}

export function registerKakaoTalkRoutes(app: Express, ctxRaw: RouteRuntimeContext, injected?: KakaoBridge) {
  const ctx = requireRuntimeContext(ctxRaw);
  const bridge = injected ?? new KakaoBridge(new KakaoStore(ctx.config.storage.configDir), new KakaoCli(), createKakaoAgent(ctx));
  app.get("/api/agent/kakaotalk", async (req, res) => {
    if (!localOnly(req, res)) return;
    res.json(await bridge.inspect());
  });
  app.get("/api/agent/kakaotalk/chats", async (req, res) => {
    if (!localOnly(req, res)) return;
    try { res.json({ chats: await bridge.chats() }); }
    catch (error) { sendError(res, error); }
  });
  app.post("/api/agent/kakaotalk/connect", async (req, res) => {
    if (!localOnly(req, res)) return;
    const body = connectBody.safeParse(req.body);
    if (!body.success) { res.status(400).json({ error: "INVALID_REQUEST" }); return; }
    try { res.json(await bridge.connect(body.data.chatId, body.data.sessionId)); }
    catch (error) { sendError(res, error); }
  });
  app.post("/api/agent/kakaotalk/disconnect", (req, res) => {
    if (!localOnly(req, res)) return;
    try { res.json(bridge.disconnect()); }
    catch (error) { sendError(res, error); }
  });
  const dispose: unknown = app.locals.disposeLocalLanAccess;
  app.locals.disposeLocalLanAccess = () => { bridge.stop(); if (typeof dispose === "function") dispose(); };
  bridge.start();
  return bridge;
}

function sendError(res: Response, error: unknown) {
  res.status(error instanceof KakaoError && error.code === "BUSY" ? 409 : 503)
    .json({ error: error instanceof KakaoError ? error.code : "KAKAOTALK_ERROR" });
}
