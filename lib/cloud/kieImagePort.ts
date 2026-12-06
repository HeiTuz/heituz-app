import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { logWarn } from '../logger.js';
import { detectImageMimeFromB64 } from '../refs.js';
import { isContentPolicyMessage } from '../fal/failure.js';
import { FalError, FalHttpError, type FalAck, type FalCancelAck, type FalQueuePort, type FalRef, type FalResult, type FalStatus } from '../fal/types.js';
import { segmentUrlSchema } from '../../shared/cloud/segments.js';
import { MAX_KIE_GRANT_LENGTH, type ReadKieGrant } from './kieCompletedArtifact.js';
import { kieTaskOf } from './kieTask.js';

const API = 'https://api.kie.ai/api/v1/jobs/';
const UPLOAD_URL = 'https://kieai.redpandaai.co/api/file-base64-upload';
export const KIE_RECORD_INFO = `${API}recordInfo?taskId=`;
export const isKieRef = (ref: FalRef) => ref.statusUrl.startsWith(KIE_RECORD_INFO);
// 결과 파일 호스트: 2026-11-19 실측. 업로드 주소(tempfile.redpandaai.co)는 입력용이라 넣지 않는다.
export const KIE_FILE_HOST = /^tempfile\.aiquickdraw\.com$/i;
export const isKieFileUrl = (url: string) => { try { return KIE_FILE_HOST.test(new URL(url).hostname); } catch { return false; } };
// shortcut: kie.ai/pricing의 1크레딧≈$0.005 근사(2026-11-19 자료). 실제 구매 단가가 다르면 이 상수를 고친다.
const KIE_USD_PER_CREDIT = 0.005;
const UPLOAD_TIMEOUT_MS = 12_000;
// 디코드 전에 헤더 크기로 거른다. 작은 파일이 거대한 픽셀로 풀려 서버 메모리를 먹는 것을 막는다.
const MAX_INPUT_PIXELS = 4096 * 4096;
const EXT: Readonly<Record<string, string>> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

export interface KieImagePortDeps {
  readonly apiKey: string;
  readonly fetch: typeof fetch;
  readonly download: FalQueuePort['download'];
  readonly readGrant?: ReadKieGrant;
  readonly reencode?: ((b64: string) => Promise<string>) | undefined;
}

/** 업로드 전에 EXIF 같은 메타데이터를 지운다. sharp는 기본 출력에서 메타데이터를 버린다(시험으로 확인). */
async function stripMetadata(b64: string): Promise<string> {
  const mime = detectImageMimeFromB64(b64), image = sharp(Buffer.from(b64, 'base64'), { limitInputPixels: MAX_INPUT_PIXELS }).rotate();
  const out = mime === 'image/jpeg' ? image.jpeg({ quality: 95 }) : mime === 'image/webp' ? image.webp({ lossless: true }) : image.png();
  return (await out.toBuffer()).toString('base64');
}
const recordUrl = (taskId: string) => KIE_RECORD_INFO + encodeURIComponent(taskId);
const unknownSubmission = (message: string, cause?: unknown) => new FalError('FAL_SUBMISSION_UNKNOWN', message, { outcome: 'unknown', cause });
const failed = (code: string, message: string, cause?: unknown) => new FalError(code, message, { outcome: 'failed', cause });
const asObject = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;

async function uploadReference(
  deps: KieImagePortDeps,
  headers: Record<string, string>,
  reencode: (b64: string) => Promise<string>,
  b64: string,
  signal: AbortSignal,
): Promise<string> {
  const mime = detectImageMimeFromB64(b64);
  if (!mime || !EXT[mime]) throw failed('KIE_UPLOAD_FAILED', 'Reference image type is not supported');
  let response: Response;
  try {
    const clean = await reencode(b64);
    response = await deps.fetch(UPLOAD_URL, { method: 'POST', redirect: 'error', headers,
      signal: AbortSignal.any([signal, AbortSignal.timeout(UPLOAD_TIMEOUT_MS)]),
      body: JSON.stringify({ base64Data: clean, uploadPath: 'heituz/inputs', fileName: `${randomUUID()}.${EXT[mime]}` }) });
  } catch (error) { throw failed('KIE_UPLOAD_FAILED', 'Reference upload did not complete', error); }
  if (response.status === 401) throw failed('FAL_AUTH_REJECTED', 'KIE refused the key');
  let body: Record<string, unknown> | null = null;
  try { body = response.ok ? asObject(await response.json()) : null; } catch { /* 본문을 못 읽으면 업로드 실패다 */ }
  if (body?.code === 401) throw failed('FAL_AUTH_REJECTED', 'KIE refused the key');
  if (!body || body.code !== 200) throw failed('KIE_UPLOAD_FAILED', 'Reference upload was refused');
  const url = segmentUrlSchema.safeParse(asObject(body.data)?.downloadUrl);
  if (!url.success) throw failed('KIE_UPLOAD_RESPONSE_INVALID', 'Reference upload answered with an address that is not allowed');
  return url.data;
}

async function fetchRecord(
  deps: KieImagePortDeps,
  headers: Record<string, string>,
  ref: FalRef,
  signal: AbortSignal,
  operation: 'status' | 'result',
): Promise<Record<string, unknown>> {
  if (ref.statusUrl !== recordUrl(ref.requestId)) throw new FalError('FAL_URL_REJECTED', 'A stored KIE address is not the record address of this task', { outcome: 'unknown' });
  const response = await deps.fetch(ref.statusUrl, { method: 'GET', redirect: 'error', headers, signal });
  if (!response.ok) throw new FalHttpError(response.status, operation);
  let body: Record<string, unknown> | null = null;
  try { body = asObject(await response.json()); } catch { /* 아래에서 처리 */ }
  const code = body?.code, data = asObject(body?.data);
  if (typeof code !== 'number') throw new FalError('FAL_STATUS_INVALID', 'KIE answered with a body that could not be read', { outcome: 'unknown' });
  if (code !== 200) throw new FalHttpError(code, operation);
  if (!data) throw new FalError('FAL_STATUS_INVALID', 'KIE answered without a record', { outcome: 'unknown' });
  return data;
}

function createTaskRejection(code: unknown, body: Record<string, unknown> | null): FalError {
  const msg = typeof body?.msg === 'string' ? body.msg : typeof body?.message === 'string' ? body.message : '';
  switch (code) {
    case 401: return failed('FAL_AUTH_REJECTED', 'KIE refused the key');
    case 402:
      logWarn('kie', 'credit_balance_exhausted');
      return failed('FAL_ACCOUNT_LOCKED', 'KIE refused the request: out of credits');
    case 404: case 422: case 455:
      if (isContentPolicyMessage(msg)) return failed('CONTENT_POLICY_REJECTED', 'KIE refused the request due to content policy');
      return failed('FAL_SUBMISSION_REJECTED', `KIE refused the request (code ${code})`);
    case 429: return failed('FAL_RATE_LIMITED', 'KIE refused the request: too many requests');
    default: return unknownSubmission(`KIE answered the submission with code ${String(code)}; whether it was accepted is not known`);
  }
}

function kieFailStatus(data: Record<string, unknown>): FalStatus {
  const failCode = typeof data.failCode === 'string' || typeof data.failCode === 'number' ? String(data.failCode).trim() : '';
  const failMsg = typeof data.failMsg === 'string' ? data.failMsg.trim() : '';
  const combined = [failCode, failMsg].filter(Boolean).join(': ');
  const uncharged = data.creditsConsumed === 0;
  const policy = failCode === '451' || isContentPolicyMessage(combined);
  const errorType = policy
    ? (uncharged ? 'kie_content_policy_uncharged' : 'kie_content_policy')
    : (uncharged ? 'kie_failed_uncharged' : 'kie_failed');
  return { state: 'COMPLETED', errorType, ...(combined ? { error: combined } : {}) };
}

async function submitKieTask(
  deps: KieImagePortDeps,
  headers: Record<string, string>,
  reencode: (b64: string) => Promise<string>,
  input: Parameters<FalQueuePort['submit']>[0],
): Promise<FalAck> {
  const task = kieTaskOf(input.endpointId, input.payload);
  if (!task) throw failed('FAL_INPUT_UNSUPPORTED', 'This request is not one the KIE lane offers');
  const urls = await Promise.all(task.images.map(image => uploadReference(deps, headers, reencode, image, input.signal)));
  const imageInput = urls.length === 0 ? {}
    : task.imageField === 'first_frame_url' ? { first_frame_url: urls[0] }
      : { image_urls: urls };
  let response: Response;
  try {
    response = await deps.fetch(`${API}createTask`, { method: 'POST', redirect: 'error', headers, signal: input.signal,
      body: JSON.stringify({ model: task.model, input: { ...task.input, ...imageInput } }) });
  } catch (error) { throw unknownSubmission('The connection ended before KIE answered the submission', error); }
  if (response.status === 401 || response.status === 403) throw failed('FAL_AUTH_REJECTED', `KIE refused the key (HTTP ${response.status})`);
  if (!response.ok) throw unknownSubmission(`KIE answered the submission with HTTP ${response.status}; whether it was accepted is not known`);
  let body: Record<string, unknown> | null = null;
  try { body = asObject(await response.json()); } catch { /* unknown으로 떨어진다 */ }
  const code = body?.code, taskId = asObject(body?.data)?.taskId;
  if (code === 200) {
    if (typeof taskId === 'string' && taskId.length > 0) {
      const url = recordUrl(taskId);
      return { endpointId: input.endpointId, requestId: taskId, statusUrl: url, responseUrl: url, cancelUrl: url, urlsDerived: false };
    }
    throw unknownSubmission('KIE accepted the submission without a task id');
  }
  throw createTaskRejection(code, body);
}

async function requestCompletedGrant(fetch: typeof globalThis.fetch, headers: Record<string, string>, url: string, signal: AbortSignal): Promise<string> {
  let body: Record<string, unknown> | null = null;
  try {
    const response = await fetch('https://api.kie.ai/api/v1/common/download-url', {
      method: 'POST', redirect: 'error', headers, signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
      body: JSON.stringify({ url }),
    });
    if (response.ok) body = asObject(await response.json());
    else await response.body?.cancel();
  } catch {
    // A JSON parse error can include the response body, which may contain a signed grant.
    signal.throwIfAborted();
  }
  const grant = body?.data;
  if (body?.code !== 200 || typeof grant !== 'string' || grant.length > MAX_KIE_GRANT_LENGTH) {
    throw new Error('KIE could not issue an artifact grant');
  }
  return grant;
}

async function readKieResult(
  deps: KieImagePortDeps,
  headers: Record<string, string>,
  ref: FalRef,
  signal: AbortSignal,
): Promise<FalResult> {
  const data = await fetchRecord(deps, headers, ref, signal, 'result');
  const invalid = (message: string) => new FalError('FAL_RESULT_INVALID', message, { outcome: 'unknown' });
  if (data.state !== 'success') throw invalid('KIE has no finished result for this task');
  let urls: unknown;
  try { urls = asObject(JSON.parse(typeof data.resultJson === 'string' ? data.resultJson : ''))?.resultUrls; } catch { /* 아래에서 처리 */ }
  const url = Array.isArray(urls) && urls.length === 1 ? segmentUrlSchema.safeParse(urls[0]) : null;
  if (!url?.success) throw invalid('KIE result does not hold exactly one usable image address');
  const credits = data.creditsConsumed;
  if (typeof credits !== 'number' || !Number.isFinite(credits) || credits < 0) throw invalid('KIE result does not state the credits consumed');
  // billableUnits는 USD로 읽힌다(cloud/quotes.ts actualCredits). exact 행에서는 쓰이지 않는다.
  const readGrant = deps.readGrant;
  const billableUnits = String(credits * KIE_USD_PER_CREDIT);
  if (!readGrant) return { images: [{ url: url.data }], billableUnits };
  const source = new URL(url.data);
  if (data.taskId !== ref.requestId || !/^[a-f0-9]{32}$/.test(ref.requestId) ||
      source.origin !== 'https://tempfile.aiquickdraw.com' || source.hash) throw invalid('KIE artifact receipt mismatch');
  const readCompleted = async (signal: AbortSignal) => {
    const grant = await requestCompletedGrant(deps.fetch, headers, url.data, signal);
    return readGrant(ref.requestId, grant, signal);
  };
  return { images: [{ url: url.data, readCompleted }], billableUnits };
}

/**
 * KIE 이미지 작업 포트(FalQueuePort 모양). createTask 응답의 코드 해석이 이 파일에서 가장 위험하다: KIE가 과금했을 수 있는데
 * 서버가 예약을 돌려주면 손해다. 그래서 작업이 만들어지지 않았다는 근거가 있는 코드만 failed이고, 나머지는 unknown(보류)이다.
 * KIE에는 멱등 키가 없으므로 어떤 호출도 재시도하지 않는다.
 */
export function kieImagePort(deps: KieImagePortDeps): FalQueuePort {
  const headers = { Authorization: `Bearer ${deps.apiKey}`, 'Content-Type': 'application/json' };
  const reencode = deps.reencode ?? stripMetadata;
  return {
    submit: input => submitKieTask(deps, headers, reencode, input),
    async status(ref, signal): Promise<FalStatus> {
      const data = await fetchRecord(deps, headers, ref, signal, 'status');
      switch (data.state) {
        case 'waiting': case 'queuing': return { state: 'IN_QUEUE' };
        case 'generating': return { state: 'IN_PROGRESS' };
        case 'success': return { state: 'COMPLETED' };
        case 'fail': return kieFailStatus(data);
        default: throw new FalError('FAL_STATUS_INVALID', 'KIE answered with a state that is not understood', { outcome: 'unknown' });
      }
    },
    result: (ref, signal) => readKieResult(deps, headers, ref, signal),
    // 취소 API는 확인되지 않았다. 네트워크 없이 거절로 답하고, 정산은 후속 조회가 한다.
    async cancel(): Promise<FalCancelAck> { return { code: 'REJECTED', httpStatus: 501 }; },
    download: deps.download,
  };
}
