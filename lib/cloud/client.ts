import { z } from 'zod';
import { cloudJobViewSchema, cloudQuoteResponseSchema, type CloudImageInput, type CloudJobRequest } from '../../shared/cloud/jobs.js';
import { balanceSchema } from '../../shared/cloud/wallet.js';
import { planCheckoutResponseSchema, planViewSchema } from '../../shared/cloud/plans.js';
import { cloudSegmentViewSchema } from '../../shared/cloud/segments.js';

export class CloudClientError extends Error {
  constructor(readonly code: string, readonly status: number) { super(code); }
}
export class CloudClient {
  readonly base: URL;
  constructor(base: string, private readonly session: () => string) {
    this.base = new URL(base);
    if (this.base.username || this.base.password || (this.base.protocol !== 'https:'
      && !(this.base.protocol === 'http:' && this.base.hostname === '127.0.0.1'))) throw new CloudClientError('CLOUD_ORIGIN_INVALID', 400);
  }
  async request(path: string, method = 'GET', body?: unknown, signal = AbortSignal.timeout(30_000)) {
    const url = new URL(path, this.base);
    if (url.origin !== this.base.origin) throw new CloudClientError('CLOUD_ORIGIN_INVALID', 400);
    // 자동 재전송 없음. 응답 유실은 byAttempt GET으로만 복구한다.
    const response = await fetch(url, { method, signal, redirect: 'error',
      headers: { Authorization: `Bearer ${this.session()}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (!response.ok) {
      if (response.status === 404 && url.pathname === '/v1/plan') throw new CloudClientError('CLOUD_ROUTE_NOT_FOUND', 404);
      const error = z.object({ code: z.string() }).parse(await response.json());
      throw new CloudClientError(error.code, response.status);
    }
    return response;
  }
  async quote(input: CloudImageInput, signal?: AbortSignal) { return cloudQuoteResponseSchema.parse(await (await this.request('/v1/quotes', 'POST', input, signal)).json()); }
  async balance() { return balanceSchema.parse(await (await this.request('/v1/wallet')).json()); }
  async segment(image: string, signal: AbortSignal) {
    return cloudSegmentViewSchema.parse(await (await this.request('/v1/segments', 'POST', { image }, signal)).json());
  }
  async segmentStatus(id: string, signal: AbortSignal) {
    return cloudSegmentViewSchema.parse(await (await this.request(`/v1/segments/${encodeURIComponent(id)}`, 'GET', undefined, signal)).json());
  }
  async plan() { return planViewSchema.parse(await (await this.request('/v1/plan')).json()); }
  /** 카드 등록 페이지 URL. 데스크톱은 이 URL을 시스템 브라우저로 열기만 한다. */
  async checkout(planId: string) {
    return planCheckoutResponseSchema.parse(await (await this.request('/v1/plan/checkout', 'POST', { planId })).json());
  }
  async submit(input: CloudJobRequest, signal?: AbortSignal) {
    return cloudJobViewSchema.parse(await (await this.request('/v1/jobs', 'POST', input, signal)).json());
  }
  async byAttempt(id: string) {
    return cloudJobViewSchema.parse(await (await this.request(`/v1/jobs?clientAttemptId=${encodeURIComponent(id)}`)).json());
  }
  async inspect(id: string, signal?: AbortSignal) {
    return cloudJobViewSchema.parse(await (await this.request(`/v1/jobs/${encodeURIComponent(id)}/reconcile`, 'POST', undefined, signal)).json());
  }
}
