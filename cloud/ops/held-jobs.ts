import { z } from 'zod';
import type { CloudStore } from '../store.js';
import type { CloudWallet } from '../wallet.js';
import { CloudJobs } from '../jobs.js';
import { CloudQuotes } from '../quotes.js';
import { CloudWorker, type BillingEvidence } from '../worker.js';
import { jobSchema } from '../jobStore.js';
import { isSweepable } from '../sweeper.js';
import { isKieRef } from '../../lib/cloud/kieImagePort.js';
import { CloudError } from '../errors.js';
import type { FalQueuePort } from '../../lib/fal/types.js';
import { dbPathOf, isMain, openOps, OpsUsageError, parseFlags, positiveInt, processIo, reportFailure, requireFlag, type OpsIo } from './common.js';

/**
 * 예약이 묶인 job 운영 CLI.
 *   list --db <path>                       읽기 전용 목록
 *   apply --db <path> --account <id> --job <id> --evidence-id <id> --request-id <fal id>
 *         --charge charged|not-charged|refunded|unknown [--credits <n>]
 *   ref가 없는(제출 결과를 모르는) job은 apply --job <id> --no-ref <id> --evidence-id <id> --charge not-charged 만 받는다.
 *   --request-id 는 쓰지 않으며 증거 requestId 는 job id 로 고정된다. charged 정산은 ref 없이 허용하지 않는다.
 * apply는 사람이 입력한 BillingEvidence만 applyBilling에 넘긴다. 자동 반환·자동 확정은 없다.
 */
export function listHeldJobs(store: CloudStore, now: () => number = Date.now, staleAcceptedMs = 6 * 3600_000) {
  // 조회가 끝난 것 외에, 스위퍼가 아직 조회 대상으로 보지만 제출 뒤 staleAcceptedMs(기본 6시간)를 넘긴 accepted 도 보여 준다(배포 전 비우기 확인용).
  const stale = (job: ReturnType<typeof jobSchema.parse>) => job.state === 'accepted' && isSweepable(job)
    && job.submittedAt !== null && now() - job.submittedAt > staleAcceptedMs;
  return store.list('job', jobSchema)
    .filter(job => job.settlement === 'held' && (job.state === 'unknown' || job.lookupEnded || stale(job)))
    .map(job => ({ accountId: job.accountId, jobId: job.id, state: job.state, code: job.code,
      chargeCredits: job.chargeCredits, lookupEnded: job.lookupEnded, requestId: job.ref?.requestId ?? null,
      submittedAt: job.submittedAt, supplier: job.ref && isKieRef(job.ref) ? 'kie' : 'fal' }));
}

function offlinePort(): FalQueuePort {
  const refuse = () => Promise.reject(new CloudError('OPS_NETWORK_FORBIDDEN'));
  return { submit: refuse, status: refuse, result: refuse, cancel: refuse, download: refuse };
}

function offlineWorker(store: CloudStore, wallet: CloudWallet, now: () => number) {
  const pricing = { version: 'ops-offline', price: () => { throw new CloudError('OPS_NETWORK_FORBIDDEN'); } };
  const quotes = new CloudQuotes(store, wallet, pricing, now, 1);
  return new CloudWorker(new CloudJobs(store, wallet, quotes, offlinePort(), now));
}

const chargeSchema = z.enum(['charged', 'not-charged', 'refunded', 'unknown']);

export function parseEvidence(flags: ReadonlyMap<string, string>): BillingEvidence {
  const noRef = flags.get('no-ref') !== undefined;
  const charge = chargeSchema.safeParse(requireFlag(flags, 'charge'));
  if (!charge.success) throw new OpsUsageError('--charge 는 charged|not-charged|refunded|unknown 중 하나여야 한다');
  const credits = flags.get('credits');
  return { evidenceId: requireFlag(flags, 'evidence-id'), requestId: requireFlag(flags, noRef ? 'job' : 'request-id'),
    charge: charge.data, ...(credits === undefined ? {} : { credits: positiveInt(credits, 'credits') }) };
}

export function applyEvidence(store: CloudStore, wallet: CloudWallet, now: () => number,
  flags: ReadonlyMap<string, string>) {
  const evidence = parseEvidence(flags), job = requireFlag(flags, 'job'), noRef = flags.get('no-ref')?.trim();
  if (noRef !== undefined && noRef !== job) throw new OpsUsageError('--no-ref 값은 --job 과 같은 작업 id 여야 한다');
  return offlineWorker(store, wallet, now).applyBilling(requireFlag(flags, 'account'), job, evidence, { noRef: noRef !== undefined });
}

export function runHeldJobs(argv: readonly string[], io: OpsIo, env: NodeJS.ProcessEnv = process.env, now = Date.now) {
  const [command, ...rest] = argv;
  if (command !== 'list' && command !== 'apply') throw new OpsUsageError('사용법: list | apply');
  const flags = parseFlags(rest);
  const { db, store, wallet } = openOps(dbPathOf(flags, env), env, now);
  try {
    const result = command === 'list' ? listHeldJobs(store, now) : applyEvidence(store, wallet, now, flags);
    io.out(JSON.stringify(result, null, 2));
  } finally { db.close(); }
}

if (isMain(import.meta.url)) {
  try { runHeldJobs(process.argv.slice(2), processIo); }
  catch (error) { process.exitCode = reportFailure(error, processIo); }
}
