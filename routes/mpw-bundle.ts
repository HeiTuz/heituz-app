import type { Express, Request, Response } from "express";
import { MpwSettingLockedError, readMpwBundleStatus, revertToBundledMpw, setMpwAutoUpdate, type MpwBundleStatusDeps } from "../lib/mpw/bundle-status.js";

/**
 * Settings > MPW: which release this server works with, the automatic update switch, and the way back to the shipped payload.
 *
 * Neither change touches the running server: the switch is saved to the config file and a revert also clears the saved
 * update state, and both are read at the next start. The answer carries the status again, so the page shows what was saved.
 */

const reply = (res: Response, status: number, body: unknown) => res.status(status).set("Cache-Control", "no-store").json(body);
const refuse = (res: Response, status: number, code: string, message: string) => reply(res, status, { error: { code, message } });

export function registerMpwBundleRoutes(app: Express, offline: boolean, deps: MpwBundleStatusDeps = {}) {
  app.get("/api/mpw/bundle", async (_req, res) => { reply(res, 200, { bundle: await readMpwBundleStatus(deps) }); });

  /** Runs a change and answers with the status after it. The offline preview has no setting to change. */
  const change = async (res: Response, run: () => Promise<Record<string, unknown>>) => {
    if (offline) return refuse(res, 503, "MPW_UPDATE_UNAVAILABLE", "MPW updates are not available in the offline preview.");
    try {
      const done = await run();
      return reply(res, 200, { ...done, bundle: await readMpwBundleStatus(deps) });
    } catch (error) {
      if (error instanceof MpwSettingLockedError) return refuse(res, 409, "MPW_AUTO_UPDATE_ENV_LOCKED", "MPW automatic updates are set by IMGGEN2_MPW_AUTO_UPDATE.");
      return refuse(res, 500, "MPW_UPDATE_SETTING_FAILED", "The MPW update setting could not be saved.");
    }
  };

  app.post("/api/mpw/bundle/auto-update", async (req: Request, res) => {
    const enabled = (req.body as { enabled?: unknown } | undefined)?.enabled;
    if (typeof enabled !== "boolean") return refuse(res, 400, "MPW_AUTO_UPDATE_VALUE_REQUIRED", "enabled must be true or false.");
    return change(res, async () => { await setMpwAutoUpdate(enabled, deps); return {}; });
  });

  app.post("/api/mpw/bundle/revert", (_req, res) => change(res, async () => ({ ...(await revertToBundledMpw(deps)) })));
}
