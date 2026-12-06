import type { CloudImageInput, CloudJobRequest } from '../../shared/cloud/jobs.js';
import { CloudClient, CloudClientError } from '../cloud/client.js';
import { FalError, type FalQueuePort, type FalRef } from './types.js';
import { buildFalRequest } from './payload.js';
import { hashCanonical } from '../engine/hash.js';
import { randomUUID } from 'node:crypto';
import { cloudInputFromFal } from '../cloud/falInput.js';

/**
 * 한 로컬 attempt에 고정한 job 요청이다. 상용 키·fal URL·원응답은 앱에 오지 않는다.
 * `request`가 없으면 제출 때 견적을 받고, 서버 견적이 `ceiling`(앱 가격표로 계산한 같은 요청의 예약액)이나 잔액을 넘으면 /v1/jobs 전에 거절한다.
 */
export function cloudPort(client: CloudClient, request?: CloudJobRequest, ceiling?: (input: CloudImageInput) => number): FalQueuePort {
  const reference = (id: string): FalRef => ({
    endpointId: 'imggen2-cloud', requestId: id,
    statusUrl: new URL(`/v1/jobs/${id}`, client.base).href,
    responseUrl: new URL(`/v1/jobs/${id}/result`, client.base).href,
    cancelUrl: new URL(`/v1/jobs/${id}/cancel`, client.base).href,
  });
  return {
    async submit({ signal, endpointId, payload, attemptId }) {
      const input = request?.input ?? cloudInputFromFal(endpointId, payload);
      const expected = await buildFalRequest({ model: input.modelId, prompt: input.prompt, size: input.size,
        quality: input.quality, format: input.format, images: input.images, referenceMaxB64Bytes: 1_000_000, maxBodyBytes: 11_000_000 });
      if (endpointId !== expected.endpointId || hashCanonical(payload) !== hashCanonical(expected.payload)) {
        throw new FalError('CLOUD_INPUT_CHANGED', 'The submitted input differs from the approved cloud quote', { outcome: 'failed' });
      }
      let approved, job;
      try { approved = request ?? await quoteWithinCeiling(client, input, ceiling, signal, attemptId); } catch (error) { throw serverRefusal(error, true); }
      try { job = await client.submit(approved, signal); } catch (error) { throw serverRefusal(error, false); }
      if (job.state === 'failed') throw new FalError(job.code ?? 'CLOUD_JOB_FAILED', 'Cloud refused the job', { outcome: 'failed' });
      return { ...reference(job.id), urlsDerived: false };
    },
    async status(ref, signal) {
      const job = await client.inspect(ref.requestId, signal);
      if (job.state === 'unknown') throw new FalError(job.code ?? 'CLOUD_JOB_UNKNOWN', 'Cloud job requires reconciliation', { outcome: 'unknown' });
      if (job.state === 'failed') throw new FalError(job.code ?? 'CLOUD_JOB_FAILED', 'Cloud job failed', { outcome: 'failed' });
      return { state: job.state === 'succeeded' ? 'COMPLETED' : 'IN_PROGRESS' };
    },
    async result(ref) { return { images: [{ url: reference(ref.requestId).responseUrl }], billableUnits: null }; },
    async cancel(ref, signal) {
      await client.request(`/v1/jobs/${encodeURIComponent(ref.requestId)}/cancel`, 'POST', undefined, signal);
      return { code: 'CANCELLATION_REQUESTED', httpStatus: 202 };
    },
    async download(url, signal) {
      const response = await client.request(url, 'GET', undefined, signal);
      return { bytes: new Uint8Array(await response.arrayBuffer()), contentType: response.headers.get('content-type') ?? undefined };
    },
  };
}

/** 503이어도 작업을 만들기 전에 나는 것이 코드로 확인되는 것: cloud/main.ts의 fal 꺼짐, 가격 정책 미설정(견적 단계, 예약 트랜잭션 안에서는 되돌려진다). */
const REFUSED_BEFORE_JOB_503: ReadonlySet<string> = new Set(['CLOUD_FAL_DISABLED', 'CREDIT_POLICY_NOT_CONFIGURED']);

/**
 * 서버가 오류 코드와 함께 거절한 4xx는 예약·작업 삽입이 한 트랜잭션이라 작업도 예약도 남기지 않는다(cloud/jobs.ts create).
 * 그래서 서버 코드를 그대로 실어 failed로 올린다. 응답을 못 받은 오류, 5xx, 읽을 수 없는 본문은 그대로 던져 unknown으로 둔다.
 * CLOUD_INPUT_INVALID는 접수 뒤의 저장소 스키마 오류도 같은 400·코드로 나가므로(cloud/app.ts errorStatus) 작업 단계에서는 확정하지 않는다.
 * 견적(/v1/quotes)은 작업도 예약도 만들지 않으므로(cloud/quotes.ts issue) 그 단계의 4xx는 코드와 상관없이 확정 거절이다.
 * 옛 서버가 참조 장수 초과를 400 CLOUD_INPUT_INVALID로 거절해도 보류가 아니라 실패가 된다.
 */
function serverRefusal(error: unknown, quoting: boolean): unknown {
  if (!(error instanceof CloudClientError)) return error;
  const { status, code } = error;
  const refused = (status >= 400 && status < 500 && (quoting || code !== 'CLOUD_INPUT_INVALID')) || (status === 503 && REFUSED_BEFORE_JOB_503.has(code));
  return refused ? new FalError(code, `Cloud refused the request (HTTP ${status}): ${code}`, { outcome: 'failed', cause: error }) : error;
}

async function quoteWithinCeiling(client: CloudClient, input: CloudImageInput, ceiling: ((input: CloudImageInput) => number) | undefined, signal: AbortSignal, attemptId?: string): Promise<CloudJobRequest> {
  const unavailable = () => new FalError('CREDIT_ESTIMATE_UNAVAILABLE', 'No local price ceiling for this cloud request', { outcome: 'failed' });
  if (!ceiling) throw unavailable(); // fail-closed: 대조할 상한이 없으면 견적도 부르지 않는다
  let limit: number;
  try { limit = ceiling(input); } catch { throw unavailable(); }
  const { quote, balance } = await client.quote(input, signal);
  if (quote.chargeCredits > limit) throw new FalError('CREDIT_QUOTE_EXCEEDS_ESTIMATE', 'Cloud quote exceeds the local price ceiling', { outcome: 'failed' });
  if (quote.chargeCredits > balance.available) throw new FalError('CREDIT_INSUFFICIENT_BALANCE', 'Cloud balance is below the quote', { outcome: 'failed' });
  // 같은 엔진 attempt의 재전송은 같은 키라 서버가 byAttempt로 기존 작업을 돌려준다(hold 한 건). 새 attempt(재시도·supersede)는 새 id다.
  return { input, clientAttemptId: attemptId ?? randomUUID(), quoteId: quote.quoteId };
}
