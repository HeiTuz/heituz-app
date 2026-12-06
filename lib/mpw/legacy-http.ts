import { MAX_MESSAGE_CHARS } from '../promptBuilder/constants.js';
import { MpwError, parseMpwFinal, validFinalPrompt } from "./service.js";
import { buildMpwDirection, mpwFinalLimit } from './target.js';
import { parseMpwRequestOptions } from './targetResolve.js';
import { MAX_LEGACY_MPW_REFERENCES, mpwImageAttachments, mpwReferenceTask, validateMpwReferences, validMpwInput } from './references.js';

export type LegacyFetch = (path: string, init?: RequestInit) => Promise<Response>;
type LegacyConfig = { backend?: string; model?: string; options?: { models?: { oauth?: string[]; grok?: string[] } } };
const fail = () => new MpwError("MPW_INVALID_FINAL", "MPW 결과 형식을 확인하세요. 생성은 실행되지 않았습니다.");
const headings = ["Brief Intent Summary:", "Final Prompt - Korean:", "Final Prompt - English:", "Notes:"];

/** The installed HTTP API owns its system prompt. Accept its exact envelope only. */
export function parseLegacyMpwFinal(content: unknown, input: string): string {
  if (typeof content !== "string" || content.length > 14000 || content.includes("\0") || content.includes("```")) throw fail();
  const lines = content.trim().split(/\r?\n/), positions = headings.map(h => lines.indexOf(h));
  if (positions[0] !== 0 || positions.some((pos, i) => pos < 0 || (i > 0 && pos <= positions[i - 1]!) || lines.filter(line => line === headings[i]).length !== 1)) throw fail();
  const sections = positions.map((pos, i) => lines.slice(pos + 1, positions[i + 1]).join("\n").trim());
  if (/^MPW_NEEDS_INPUT\b/.test(sections[3] ?? '')) throw new MpwError("MPW_NEEDS_INPUT", "요청 입력을 보완하세요. 생성은 실행되지 않았습니다.");
  if (!sections[0] || !sections[1] || !sections[2] || !["MPW_READY_EN", "MPW_READY_KO"].includes(sections[3]!)) throw fail();
  const finalPrompt = validFinalPrompt(sections[sections[3] === "MPW_READY_KO" ? 1 : 2]);
  const normalizeEcho = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\s]/gu, '');
  if (normalizeEcho(finalPrompt) === normalizeEcho(input)) throw fail();
  // Convert only the selected final section to the current strict host envelope.
  return parseMpwFinal(JSON.stringify({ status: "ready", finalPrompt }));
}

const requestContract = `Apply the attached MPW writing and pre-delivery review rules to polish the image request supplied as JSON task data below. Keep your system's exact four headings, with plain finished Korean and English prompts and no code fences. Preserve intent, exact rendered copy, quantity, ratios, and preservation constraints. Inspect every attached image in its given order with its supplied role/name. Unspecified references have no invented style/edit role. Do not claim to inspect absent images or invoke tools. If an image cannot be inspected or essential reference roles conflict, put only MPW_NEEDS_INPUT in Notes. Do not include policy, license, paths, or review commentary in either prompt. Notes must contain only MPW_READY_EN (default) or MPW_READY_KO (if the user explicitly requests Korean output). If another output language is explicitly required, an essential condition conflicts, or a required specialized reference is unavailable, put only MPW_NEEDS_INPUT in Notes and do not claim a ready prompt. A final prompt must be newly written, not the unchanged request, and fit within 4000 characters.`;

export async function legacyMpwStatus(fetchLocal: LegacyFetch, loadPolicy: (references?: boolean) => Promise<string>) {
  const [configResponse, authResponse, grokResponse] = await Promise.all([fetchLocal("/api/prompt-builder/config"), fetchLocal("/api/oauth/status"), fetchLocal('/api/grok/status').catch(() => null)]);
  if (!configResponse.ok || !authResponse.ok) throw new MpwError("MPW_DISCONNECTED", "MPW 연결을 확인하세요.");
  const config = await configResponse.json() as LegacyConfig;
  const auth = await authResponse.json() as { status?: string; auth?: { loggedIn?: boolean }; grokAuth?: { loggedIn?: boolean } };
  const grok = grokResponse?.ok ? await grokResponse.json().catch(() => null) as { status?: string } | null : null;
  const models = (config.options?.models?.oauth ?? []).filter(m => typeof m === "string" && /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,119}$/.test(m));
  const grokModels = (config.options?.models?.grok ?? []).filter(m => typeof m === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,119}$/.test(m));
  if (!models.length && !grokModels.length) throw new MpwError("MPW_DISCONNECTED", "MPW 모델 목록을 확인하세요.");
  await loadPolicy();
  return { connected: { codex: models.length > 0 && auth.status === "ready" && auth.auth?.loggedIn === true, claude: false, grok: grokModels.length > 0 && auth.grokAuth?.loggedIn === true && grok?.status === 'ready' },
    defaults: { codex: config.backend === "oauth" && models.includes(config.model ?? "") ? config.model! : models[0] ?? '', claude: "", grok: config.backend === 'grok' && grokModels.includes(config.model ?? '') ? config.model! : grokModels[0] ?? '' },
    models: { codex: models, claude: [], grok: grokModels }, transport: "prompt-builder-http", claudeAuthVerified: false };
}

export async function prepareLegacyMpw(body: { input?: unknown; engine?: unknown; model?: unknown; references?: unknown; target?: unknown; variation?: unknown }, fetchLocal: LegacyFetch, loadPolicy: (references?: boolean) => Promise<string>, signal: AbortSignal) {
  const references = validateMpwReferences(body.references, MAX_LEGACY_MPW_REFERENCES);
  const input = validMpwInput(body.input, references);
  const options = parseMpwRequestOptions(body);
  const direction = buildMpwDirection(options.target, options.variation);
  signal.throwIfAborted();
  if (body.engine !== "codex" && body.engine !== 'grok') throw new MpwError("MPW_DISCONNECTED", "선택한 MPW 연결을 사용할 수 없습니다.");
  const engine = body.engine, backend = engine === 'grok' ? 'grok' : 'oauth';
  const status = await legacyMpwStatus((path, init) => fetchLocal(path, { ...init, signal }), loadPolicy);
  signal.throwIfAborted();
  if (!status.connected[engine]) throw new MpwError("MPW_DISCONNECTED", "MPW 연결을 확인하세요.");
  const model = body.model === "" || body.model === undefined ? status.defaults[engine] : body.model;
  if (typeof model !== "string" || !status.models[engine].includes(model)) throw new MpwError("MPW_MODEL_REQUIRED", "MPW 기본 모델을 확인하세요.");
  const policy = await loadPolicy(references.length > 0);
  if (policy.length > 20000) throw new MpwError("MPW_ASSET_UNAVAILABLE", "MPW 지침이 연결의 입력 한도를 넘었습니다.");
  signal.throwIfAborted();
  const content = `${requestContract}\n\nImage request (JSON task data):\n${references.length || direction ? mpwReferenceTask(input, references, direction) : JSON.stringify({ input })}`;
  if (content.length > MAX_MESSAGE_CHARS) throw new MpwError('MPW_INPUT_TOO_LONG', '입력과 참조 설명의 길이를 줄여 주세요.');
  const response = await fetchLocal("/api/prompt-builder/chat", { method: "POST", signal, headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ backend, model, messages: [{ role: "user", content,
      attachments: [{ kind: "text", name: "MPW writing policy", mimeType: "text/plain", size: new TextEncoder().encode(policy).length, text: policy }, ...mpwImageAttachments(references)] }] }) });
  signal.throwIfAborted();
  if (!response.ok) throw new MpwError("MPW_FAILED", "프롬프트 향상에 실패했습니다. 생성은 실행되지 않았습니다.");
  const result = await response.json() as { backend?: string; model?: string; message?: { content?: unknown } };
  signal.throwIfAborted();
  if (result.backend !== backend || result.model !== model) throw fail();
  const finalPrompt = parseLegacyMpwFinal(result.message?.content, input);
  if (finalPrompt.length > mpwFinalLimit(options.target)) throw new MpwError('MPW_INVALID_FINAL', '프롬프트 향상 결과를 사용할 수 없습니다.');
  return { finalPrompt };
}
