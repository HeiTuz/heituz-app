import { z } from 'zod';
import { createHash } from 'node:crypto';
import type { CloudStore } from './store.js';
import { CloudError } from './errors.js';
import { detectImageMimeFromB64, detectVideoMimeFromB64 } from '../lib/refs.js';

const resultSchema = z.object({
  b64: z.string(),
  contentType: z.string(),
  hash: z.string(),
  size: z.number().int().nonnegative().optional(),
  watermarked: z.boolean().optional(),
});
const isStorable = (b64: string) => Boolean(detectImageMimeFromB64(b64) || detectVideoMimeFromB64(b64));
export interface KeepResultOptions {
  readonly watermarked?: boolean | undefined;
}
/** 결과와 실청구 증거를 같은 FULL 트랜잭션으로 보존한다. 지갑 정산은 이 사본을 롤백하지 않는다. */
export function keepResult(store: CloudStore, jobId: string, bytes: Uint8Array, contentType: string,
  evidence: { readonly requestId: string; readonly billableUnits: string | null }, options?: KeepResultOptions) {
  const result = {
    b64: Buffer.from(bytes).toString('base64'),
    contentType,
    hash: createHash('sha256').update(bytes).digest('hex'),
    size: bytes.byteLength,
    ...(options?.watermarked === undefined ? {} : { watermarked: options.watermarked }),
  };
  // 실패한 다운로드 본문도 보존한다. 뒤의 정상 GET이 그 사본을 덮어쓰지 않는다.
  const candidateId = JSON.stringify([jobId, result.hash]);
  store.transaction(() => {
    if (!store.get('result-candidate', candidateId, resultSchema)) store.insert('result-candidate', candidateId, result);
  });
  store.transaction(() => {
    const previous = store.get('result', jobId, resultSchema);
    if (previous && previous.hash !== result.hash) {
      if (isStorable(previous.b64)) throw new CloudError('CLOUD_RESULT_CONFLICT');
      if (isStorable(result.b64)) store.put('result', jobId, result);
      else return;
    }
    if (!previous) store.insert('result', jobId, result);
    store.put('fal-result-evidence', jobId, evidence);
  });
  return result;
}
export function readResult(store: CloudStore, jobId: string) {
  const result = store.get('result', jobId, resultSchema);
  if (!result) return undefined;
  const bytes = Buffer.from(result.b64, 'base64');
  if (createHash('sha256').update(bytes).digest('hex') !== result.hash) throw new CloudError('CLOUD_RESULT_CORRUPT', 500);
  if (result.size !== undefined && result.size !== bytes.byteLength) throw new CloudError('CLOUD_RESULT_CORRUPT', 500);
  return {
    bytes,
    hash: result.hash,
    contentType: result.contentType,
    size: result.size ?? bytes.byteLength,
    ...(result.watermarked === undefined ? {} : { watermarked: result.watermarked }),
  };
}
