import { requestPromptBuilderChat } from "../promptBuilder/client.js";
import { MPW_MODELS, MAX_MESSAGE_CHARS } from "../promptBuilder/constants.js";
import { requireRuntimeContext, type RouteRuntimeContext } from "../runtimeContext.js";
import { chatgptAccountState } from "../chatgptAccountState.js";
import { grokAuthStatus } from "../authStatus.js";
import { loadGrokCredentials } from "../xaiAuth.js";
import { grokLiveStatus } from "../grokStatus.js";
import { MpwService, MpwError, parseMpwFinal, type PromptEnhancer } from "./service.js";
import { loadInstalledMpwPolicy } from "./installed-policy.js";
import { mpwImageAttachments, mpwReferenceTask, validateMpwReferences } from './references.js';

type Chat = typeof requestPromptBuilderChat;

// MPW defaults to the newest writer of each account; the prompt builder keeps its own defaults.
export const DEFAULT_MPW_GPT_MODEL = MPW_MODELS.oauth[0];
export const DEFAULT_MPW_GROK_MODEL = MPW_MODELS.grok[0];

export function imggen2MpwDefaultModel(ctx: RouteRuntimeContext, engine: 'codex' | 'grok' = 'codex'): string {
  const config = requireRuntimeContext(ctx).config.promptBuilder;
  const backend = engine === 'grok' ? 'grok' : 'oauth';
  if (config.backend === backend && (MPW_MODELS[backend] as readonly string[]).includes(config.model)) return config.model;
  return backend === 'oauth' ? DEFAULT_MPW_GPT_MODEL : DEFAULT_MPW_GROK_MODEL;
}

// MPW output has a strict server envelope. Only finalPrompt crosses into
// generation/history; unresolved inputs and additional fields fail closed.
export function extractImggen2FinalPrompt(content: string, limit = 4000): string {
  return parseMpwFinal(content, limit);
}

/**
 * Whether the Grok account is connected, for the Grok MPW engine: the same live answer the settings card shows (lib/grokStatus.ts),
 * kept for a few seconds because MPW readiness is asked on every status read. An account the service no longer accepts (a refused
 * refresh) is not connected, so the MPW gate stops the run instead of failing in the middle of it. When the probe cannot tell (an
 * outage, an unreachable api.x.ai) the stored session decides, so a connected user is not shown "not connected" by a network blip.
 */
const READY_TTL_MS = 10_000;
export function grokAccountReady(ctx: RouteRuntimeContext, now: () => number = Date.now): () => Promise<boolean> {
  let cached: { at: number; ready: boolean } | null = null;
  return async () => {
    if (cached && now() - cached.at < READY_TTL_MS) return cached.ready;
    const live = await grokLiveStatus(ctx);
    const stored = grokAuthStatus(loadGrokCredentials(ctx.grokAuthConfigDir)).loggedIn;
    const refused = live.status === "offline" && live.reason === "login_required";
    const ready = live.status === "ready" || (!refused && stored);
    cached = { at: now(), ready };
    return ready;
  };
}

export function imggen2MpwConnected(ctx: RouteRuntimeContext, claudeAvailable = false) {
  return { codex: chatgptAccountState(requireRuntimeContext(ctx)) === "ready", claude: claudeAvailable, grok: false };
}

// No CLI, credential discovery, or upstream call occurs during construction.
// The original router owns auth and allowed models. Explicit OAuth never falls
// back to the paid API lane. Claude requires a separately supplied adapter.
export function createImggen2MpwService(ctx: RouteRuntimeContext, chat: Chat = requestPromptBuilderChat,
  loadPolicy: (references?: boolean) => Promise<string> = references => loadInstalledMpwPolicy(undefined, references),
  claude?: PromptEnhancer, grokReady?: () => Promise<boolean>): MpwService {
  // Runtime has no credential-free verified Grok readiness field. The native
  // lane stays disconnected unless the host supplies its official readiness API.
  const adapter = (backend: 'oauth' | 'grok'): PromptEnhancer => ({ supportsReferences: true, async isReady() {
    const ready = backend === 'oauth' ? chatgptAccountState(requireRuntimeContext(ctx)) === 'ready' : await grokReady?.() === true;
    if (!ready) return false;
    await loadPolicy(); return true;
  }, async enhance({ input, model, signal, references, direction }) {
    signal?.throwIfAborted();
    const refs = validateMpwReferences(references);
    const systemPrompt = await loadPolicy(refs.length > 0);
    signal?.throwIfAborted();
    const runtime = requireRuntimeContext(ctx);
    const content = mpwReferenceTask(input, refs, direction);
    if (content.length > MAX_MESSAGE_CHARS) throw new MpwError('MPW_INPUT_TOO_LONG', '입력과 참조 설명의 길이를 줄여 주세요.');
    const result = await chat(ctx, {
      backend, model,
      messages: [{ role: "user", content, ...(refs.length ? { attachments: mpwImageAttachments(refs) } : {}) }],
    }, { [backend]: { status: (backend === 'oauth' ? chatgptAccountState(runtime) === 'ready' : await grokReady?.() === true) ? 'ready' : 'disconnected' } }, signal, { systemPrompt });
    signal?.throwIfAborted();
    return { finalPrompt: extractImggen2FinalPrompt(result.message.content, direction?.target?.maxChars) };
  } });
  return new MpwService({ codex: adapter('oauth'), ...(grokReady ? { grok: adapter('grok') } : {}), ...(claude ? { claude } : {}) });
}
