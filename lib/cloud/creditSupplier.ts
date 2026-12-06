import { FalError, type FalQueuePort } from '../fal/types.js';
import { isKieFileUrl, isKieRef } from './kieImagePort.js';
import { kieTaskOf } from './kieTask.js';

export type CreditSupplierMode = 'fal' | 'kie-first';

/**
 * 크레딧 작업의 공급처를 제출 시점에 고르는 합성 포트. 견적·가격은 공급처를 모른다(fal 표 그대로).
 * 제출만 mode를 본다. 조회·취소는 ref가 KIE 것이면 mode와 상관없이 KIE로 가서, 'fal'로 되돌려도 진행 중인 KIE 작업이 이어진다.
 */
export function creditSupplierPort(ports: { fal: FalQueuePort; kie?: FalQueuePort | undefined }, mode: CreditSupplierMode): FalQueuePort {
  const portOf = (ref: Parameters<FalQueuePort['status']>[0]): FalQueuePort => {
    if (!isKieRef(ref)) return ports.fal;
    if (!ports.kie) throw new FalError('FAL_URL_REJECTED', 'This task belongs to KIE, which is not configured', { outcome: 'unknown' });
    return ports.kie;
  };
  return {
    submit: input => (mode === 'kie-first' && ports.kie && kieTaskOf(input.endpointId, input.payload) ? ports.kie : ports.fal).submit(input),
    status: async (ref, signal) => portOf(ref).status(ref, signal),
    result: async (ref, signal) => portOf(ref).result(ref, signal),
    cancel: async (ref, signal) => portOf(ref).cancel(ref, signal),
    // 다운로드에는 ref가 없어 주소의 호스트로 가른다. KIE 결과 호스트는 KIE 다운로드의 판정(관측 경고)을 받고, 그 밖은 fal 판정을 받는다.
    download: (url, signal) => (ports.kie && isKieFileUrl(url) ? ports.kie : ports.fal).download(url, signal),
  };
}
