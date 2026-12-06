import { jobSchema } from './jobStore.js';
import type { CloudStore } from './store.js';
import type { CloudWorker } from './worker.js';

/** 스위퍼가 조회 대상으로 보는 기준. 운영 목록(held-jobs)도 같은 기준을 쓴다. */
export const isSweepable = (job: { lookupEnded: boolean; state: string; settlement: string }) => !job.lookupEnded
  && (job.state === 'accepted' || job.state === 'unknown' || (job.state === 'failed' && job.settlement === 'committed'));

/** 새 제출 권한이 없는 조회 루프. 한 회차가 끝나기 전 다음 회차는 건너뛴다. */
export function createCloudSweeper(store: CloudStore, worker: Pick<CloudWorker, 'inspect'>,
  log: (entry: { code: string; path: string }) => void = entry => console.error(JSON.stringify(entry)),
  onSweep?: () => void | Promise<void>) {
  let pending: Promise<void> | undefined;
  async function inspectOpenJobs() {
    try {
      for (const job of store.listWhere('job', 'state', ['accepted', 'unknown', 'failed'], jobSchema)) {
        if (!isSweepable(job)) continue;
        try { await worker.inspect(job.accountId, job.id); }
        catch { log({ code: 'CLOUD_SWEEP_INSPECT_FAILED', path: '/sweeper' }); }
      }
      await onSweep?.();
    } catch { log({ code: 'CLOUD_SWEEP_FAILED', path: '/sweeper' }); }
  }
  return {
    run(): Promise<void> {
      if (pending) return pending;
      pending = inspectOpenJobs().finally(() => { pending = undefined; });
      return pending;
    },
    async drain() { await pending; },
  };
}
