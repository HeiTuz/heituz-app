import { PINNED_MPW } from '../mpw/pinned.js';
import { validateMpwReferences } from '../mpw/references.js';
import { cloudMpwQuoteResponseSchema, cloudMpwViewSchema } from '../../shared/cloud/mpw.js';
import type { CloudClient } from './client.js';

/** 앱 연결 지점. 내 계정 MPW에서 자동 전환하지 않으며 사용자가 승인한 attempt/quote가 필수다. */
export function cloudMpwPort(client: CloudClient) {
  const inputOf = (input: string, references: unknown = []) => ({
    input, references: validateMpwReferences(references), version: PINNED_MPW.version, manifestSha256: PINNED_MPW.manifestSha256,
  });
  return {
    async quote(input: string, references?: unknown) {
      return cloudMpwQuoteResponseSchema.parse(await (await client.request('/v1/mpw/quotes', 'POST', inputOf(input, references))).json());
    },
    async execute(clientAttemptId: string, quoteId: string, input: string, references?: unknown, signal?: AbortSignal) {
      return cloudMpwViewSchema.parse(await (await client.request('/v1/mpw/jobs', 'POST',
        { clientAttemptId, quoteId, input: inputOf(input, references) }, signal)).json());
    },
    async byAttempt(clientAttemptId: string) {
      return cloudMpwViewSchema.parse(await (await client.request(`/v1/mpw/jobs?clientAttemptId=${encodeURIComponent(clientAttemptId)}`)).json());
    },
    async recover(id: string) {
      return cloudMpwViewSchema.parse(await (await client.request(`/v1/mpw/jobs/${encodeURIComponent(id)}/reconcile`, 'POST')).json());
    },
  };
}
