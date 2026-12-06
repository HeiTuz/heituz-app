import type Database from 'better-sqlite3';
import { STORE_PURCHASE_SCOPE, storePurchaseSchema } from '../billing/mobileIap.js';
import { jobSchema, type CloudJob } from '../jobStore.js';
import { listAbuseReports, listAccountSuspensions } from '../reports.js';
import type { CloudStore } from '../store.js';
import { bucketSchema, entrySchema } from '../walletSchema.js';
import {
  dbPathOf,
  identityRows,
  isMain,
  openOps,
  OpsUsageError,
  parseFlags,
  processIo,
  reportFailure,
  type OpsIo,
} from './common.js';

/**
 * 베타 원가·성공률·매출 집계 CLI.
 *   summary --db <path> [--since <ISO>] [--until <ISO>]
 * 네트워크·외부 호출 없이 SQLite cloud_records만 읽기 전용으로 집계한다.
 */
export interface CostUnitTable {
  readonly faceSheetKrw: number;
  readonly bodySheetKrw: number;
  readonly styleImageKrw: number;
  readonly highresImageKrw: number;
  readonly videoKrw: number;
}

export const DEFAULT_COST_UNITS_KRW: CostUnitTable = {
  faceSheetKrw: 104,
  bodySheetKrw: 68,
  styleImageKrw: 68,
  highresImageKrw: 84,
  videoKrw: 335,
};

function inWindow(at: number | null, since?: number, until?: number): boolean {
  if (at === null) return since === undefined && until === undefined;
  if (since !== undefined && at < since) return false;
  if (until !== undefined && at > until) return false;
  return true;
}

function isModerationRejected(job: CloudJob): boolean {
  return job.code === 'CLOUD_MODERATION_REJECTED'
    || job.moderation?.input?.outcome === 'reject'
    || job.moderation?.output?.outcome === 'reject';
}

function summarizeJobs(jobs: readonly CloudJob[], units: CostUnitTable) {
  let succeeded = 0, failed = 0, held = 0, canceled = 0, moderationRejected = 0;
  let image = 0, video = 0, faceSheet = 0, bodySheet = 0, styleWithSheet = 0;
  let costFace = 0, costBody = 0, costStyle = 0, costVideo = 0;
  for (const job of jobs) {
    if (job.state === 'succeeded') succeeded++;
    else if (job.state === 'failed') failed++;
    else if (job.state === 'canceled') canceled++;
    if (job.settlement === 'held') held++;
    const rejected = isModerationRejected(job);
    if (rejected) moderationRejected++;
    if (job.kind === 'video') {
      video++;
      if (job.state === 'succeeded') costVideo += units.videoKrw;
      continue;
    }
    image++;
    const kind = job.enrollment?.kind;
    if (kind === 'face_sheet') { faceSheet++; if (job.state === 'succeeded') costFace += units.faceSheetKrw; }
    else if (kind === 'body_sheet') { bodySheet++; if (job.state === 'succeeded') costBody += units.bodySheetKrw; }
    else {
      if (kind === 'style_with_sheet') styleWithSheet++;
      if (job.state === 'succeeded') costStyle += units.styleImageKrw;
    }
  }
  const denom = Math.max(0, jobs.length - moderationRejected);
  const successRateExcludingModeration = denom === 0 ? null : Number((succeeded / denom).toFixed(4));
  return {
    jobs: {
      total: jobs.length, succeeded, failed, held, canceled, moderationRejected,
      successRateExcludingModeration,
      byKind: { image, video, faceSheet, bodySheet, styleWithSheet },
    },
    estimatedCostKrw: {
      total: costFace + costBody + costStyle + costVideo,
      byKind: { faceSheet: costFace, bodySheet: costBody, styleImage: costStyle, video: costVideo },
    },
  };
}

function summarizeCredits(store: CloudStore, since?: number, until?: number) {
  const grantedBySource: Record<string, number> = { plan_cycle: 0, addon: 0, trial: 0, adjustment: 0, compensation: 0 };
  for (const bucket of store.list('bucket', bucketSchema)) {
    if (!inWindow(bucket.grantedAt, since, until)) continue;
    grantedBySource[bucket.source] = (grantedBySource[bucket.source] ?? 0) + bucket.amount;
  }
  let committed = 0, released = 0, refunded = 0, expired = 0;
  for (const entry of store.list('wallet-entry', entrySchema)) {
    if (!inWindow(entry.at, since, until)) continue;
    if (entry.kind === 'commit') committed += entry.amount;
    else if (entry.kind === 'release') released += entry.amount;
    else if (entry.kind === 'refund') refunded += entry.amount;
    else if (entry.kind === 'expire') expired += entry.amount;
  }
  return { grantedBySource, committed, released, refunded, expired };
}

function summarizeStoreRevenue(store: CloudStore, since?: number, until?: number) {
  let purchaseCount = 0, refundCount = 0, grossKrw = 0, refundedKrw = 0;
  for (const row of store.list(STORE_PURCHASE_SCOPE, storePurchaseSchema)) {
    if (inWindow(row.grantedAt, since, until)) {
      purchaseCount++;
      grossKrw += row.priceKrw;
    }
    if (row.status === 'refunded' && inWindow(row.refundedAt, since, until)) {
      refundCount++;
      refundedKrw += row.priceKrw;
    }
  }
  return { purchaseCount, refundCount, grossKrw, refundedKrw, netKrw: grossKrw - refundedKrw };
}

export function buildCostReport(
  db: Database.Database,
  store: CloudStore,
  options: { readonly since?: number; readonly until?: number; readonly pricing?: CostUnitTable } = {},
) {
  const units = options.pricing ?? DEFAULT_COST_UNITS_KRW;
  const jobs = store.list('job', jobSchema).filter(job => inWindow(job.submittedAt ?? job.firstCompletedAt, options.since, options.until));
  const reports = listAbuseReports(store).filter(r => inWindow(r.createdAt, options.since, options.until));
  const reportCounts = { open: 0, reviewing: 0, resolved: 0, dismissed: 0 };
  for (const report of reports) reportCounts[report.status]++;
  const { jobs: jobSummary, estimatedCostKrw } = summarizeJobs(jobs, units);
  return {
    window: { since: options.since ?? null, until: options.until ?? null },
    accounts: {
      totalIdentities: identityRows(db).length,
      activeSuspended: listAccountSuspensions(store, true).length,
    },
    jobs: jobSummary,
    credits: summarizeCredits(store, options.since, options.until),
    estimatedCostKrw,
    storeRevenue: summarizeStoreRevenue(store, options.since, options.until),
    reports: reportCounts,
  };
}

function parseOptionalIso(raw: string | undefined, flag: string): number | undefined {
  if (raw === undefined) return undefined;
  const ms = Date.parse(raw);
  if (Number.isNaN(ms)) throw new OpsUsageError(`--${flag} 은(는) ISO 날짜여야 한다`);
  return ms;
}

export function runCostReport(
  argv: readonly string[],
  io: OpsIo,
  env: NodeJS.ProcessEnv = process.env,
  now: () => number = Date.now,
) {
  const [command, ...rest] = argv;
  if (command !== 'summary') throw new OpsUsageError('사용법: summary --db <path> [--since <ISO>] [--until <ISO>]');
  const flags = parseFlags(rest);
  const since = parseOptionalIso(flags.get('since'), 'since');
  const until = parseOptionalIso(flags.get('until'), 'until');
  const { db, store } = openOps(dbPathOf(flags, env), env, now);
  try {
    io.out(JSON.stringify(buildCostReport(db, store, {
      ...(since !== undefined ? { since } : {}),
      ...(until !== undefined ? { until } : {}),
    }), null, 2));
  } finally {
    db.close();
  }
}

if (isMain(import.meta.url)) {
  try { runCostReport(process.argv.slice(2), processIo); }
  catch (error) { process.exitCode = reportFailure(error, processIo); }
}
