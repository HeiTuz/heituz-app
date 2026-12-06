import type { RuntimeContext } from "../../runtimeContext.js";
import { createImggen2MpwService, grokAccountReady } from "../../mpw/imggen2-enhancer.js";
import { createLazyInstalledClaudeEnhancer } from "../../mpw/installed-claude.js";
import { MpwService } from "../../mpw/service.js";

/** One prompt-writing service per app context: the host's own when it supplied one, else the native engines. */
const services = new WeakMap<object, MpwService>();

export function mpwServiceOf(ctx: RuntimeContext): MpwService {
  if (ctx.mpwService) return ctx.mpwService;
  let service = services.get(ctx);
  if (!service) {
    service = createImggen2MpwService(ctx, undefined, undefined, createLazyInstalledClaudeEnhancer(), grokAccountReady(ctx));
    services.set(ctx, service);
  }
  return service;
}
