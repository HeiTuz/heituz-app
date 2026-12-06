import { validateMpwReferences, validMpwInput, type MpwReference } from './references.js';
import { buildMpwDirection, mpwFinalLimit, type MpwDirection, type MpwTarget, type MpwVariation } from './target.js';
export type MpwEngine = "codex" | "claude" | "grok";
export interface PromptEnhancer {
  isReady?(): Promise<boolean>;
  supportsReferences?: boolean;
  enhance(input: { input: string; model: string; references?: MpwReference[]; direction?: MpwDirection; signal?: AbortSignal }): Promise<{ finalPrompt: string }>;
}
export type MpwSelection = { engine: MpwEngine; model: string };
export type MpwPrepareOptions = { target?: MpwTarget | undefined; variation?: MpwVariation | undefined };
export class MpwError extends Error {
  /** `cause`: what actually went wrong underneath a generic failure (a transport error, a CLI that exited); the engine classifies the attempt by it. */
  constructor(readonly code: string, message: string, cause?: unknown) { super(message, cause === undefined ? undefined : { cause }); }
}
export function validFinalPrompt(value: unknown, limit = 4000): string {
  if (typeof value !== "string" || !value.trim() || value.length > limit || value.includes("\0")) {
    throw new MpwError("MPW_INVALID_FINAL", "프롬프트 향상 결과를 사용할 수 없습니다.");
  }
  return value;
}
export function parseMpwFinal(content: string, limit = 4000): string {
  let value: unknown;
  try { value = JSON.parse(content); } catch { throw new MpwError("MPW_INVALID_FINAL", "MPW 결과 형식을 확인하세요."); }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new MpwError("MPW_INVALID_FINAL", "MPW 결과 형식을 확인하세요.");
  const output = value as Record<string, unknown>;
  if (output.status === "needs-input") throw new MpwError("MPW_NEEDS_INPUT", "요청의 충돌 조건이나 필요한 입력을 확인하세요. 생성은 실행되지 않았습니다.");
  if (output.status !== "ready" || Object.keys(output).sort().join(",") !== "finalPrompt,status") throw new MpwError("MPW_INVALID_FINAL", "MPW 결과 형식을 확인하세요.");
  return validFinalPrompt(output.finalPrompt, limit);
}
export class MpwService {
  constructor(private readonly engines: Partial<Record<MpwEngine, PromptEnhancer>> = {}) {}
  connected() { return { codex: !!this.engines.codex, claude: !!this.engines.claude, grok: !!this.engines.grok }; }
  async readyConnected() {
    const ready = async (engine: MpwEngine) => {
      const adapter = this.engines[engine];
      if (!adapter) return false;
      try { return adapter.isReady ? await adapter.isReady() : true; } catch { return false; }
    };
    const [codex, claude, grok] = await Promise.all([ready("codex"), ready("claude"), ready("grok")]);
    return { codex, claude, grok };
  }
  async prepare(input: string, enabled: boolean, selection: MpwSelection, signal?: AbortSignal, rawReferences?: unknown, options: MpwPrepareOptions = {}): Promise<string> {
    const references = validateMpwReferences(rawReferences);
    validMpwInput(input, enabled ? references : []);
    if (!enabled) return input;
    if (signal?.aborted) throw new MpwError("MPW_CANCELED", "프롬프트 향상을 취소했습니다.");
    const adapter = this.engines[selection.engine];
    if (!adapter) throw new MpwError("MPW_DISCONNECTED", "선택한 MPW 연결을 사용할 수 없습니다.");
    if (references.length && adapter.supportsReferences !== true) throw new MpwError('MPW_REFERENCE_UNSUPPORTED', '선택한 MPW 연결은 참조 이미지 분석을 지원하지 않습니다. 생성은 실행되지 않았습니다.');
    if (adapter.isReady && !await adapter.isReady()) throw new MpwError("MPW_DISCONNECTED", "MPW 텍스트 에이전트의 계정 인증을 확인하세요.");
    if (signal?.aborted) throw new MpwError("MPW_CANCELED", "프롬프트 향상을 취소했습니다.");
    if (!selection.model || !/^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,119}$/.test(selection.model)) {
      throw new MpwError("MPW_MODEL_REQUIRED", "프롬프트 향상 기본 모델을 입력하세요.");
    }
    let canceled: (() => void) | undefined;
    const abort = new Promise<never>((_resolve, reject) => {
      canceled = () => reject(new MpwError("MPW_CANCELED", "프롬프트 향상을 취소했습니다."));
      signal?.addEventListener("abort", canceled, { once: true });
    });
    try {
      const direction = buildMpwDirection(options.target, options.variation);
      const output = await Promise.race([adapter.enhance({ input, model: selection.model, ...(references.length ? { references } : {}), ...(direction ? { direction } : {}), ...(signal ? { signal } : {}) }), abort]);
      if (signal?.aborted) throw new MpwError("MPW_CANCELED", "프롬프트 향상을 취소했습니다.");
      const finalPrompt = validFinalPrompt(output.finalPrompt, mpwFinalLimit(options.target));
      const normalized = (text: string) => text.normalize("NFKC").toLowerCase().replace(/[\p{P}\p{S}\s]/gu, "");
      if (normalized(input) && normalized(input) === normalized(finalPrompt)) throw new MpwError("MPW_INVALID_FINAL", "원문과 같은 응답을 향상 결과로 사용할 수 없습니다.");
      return finalPrompt;
    } catch (error) {
      if (error instanceof MpwError && ["MPW_CANCELED", "MPW_ASSET_UNAVAILABLE", "MPW_NEEDS_INPUT", "MPW_INPUT_TOO_LONG", "MPW_INVALID_REFERENCE", "MPW_REFERENCE_UNSUPPORTED"].includes(error.code)) throw error;
      throw new MpwError("MPW_FAILED", "프롬프트 향상에 실패했습니다. 생성은 실행되지 않았습니다.", error);
    } finally { if (canceled) signal?.removeEventListener("abort", canceled); }
  }
}
