import { jobFailure, resultVerdict, lookupFailure, downloadFailure } from '../lib/fal/failure.js';
import { detectImageMimeFromB64, detectVideoMimeFromB64 } from '../lib/refs.js';
import type { EnrollmentSheetKind } from '../shared/cloud/enrollment.js';
import { regrantDailyFreeOnChargedFailure, type DailyFreeConfig } from './dailyFree.js';
import { enrollmentRevision, readEnrollmentSheetBytes, saveEnrollmentSheet } from './enrollmentStore.js';
import type { CloudJobs } from './jobs.js';
import { getJob, jobView, type CloudJob } from './jobStore.js';
import {
  buildModerationRecord, enforceModeration, runOutputModeration, sha256Hex,
  type ModerationPort, type ModerationRecord,
} from './moderation.js';
import { keepResult, readResult } from './results.js';
import { recordPresetGeneration } from './presetMetrics.js';
import { applyResultPostProcess, shouldApplyWatermark } from './watermark.js';
import { CloudError } from './errors.js';
import { z } from 'zod';

export interface ResultPostProcessContext {
  readonly bytes: Uint8Array;
  readonly contentType: string;
  readonly watermark: boolean;
  readonly accountId: string;
  readonly jobId: string;
}

export interface ResultPostProcessValue {
  readonly bytes: Uint8Array;
  readonly contentType: string;
  readonly watermarked: boolean;
}

export type ResultPostProcessor = (
  input: ResultPostProcessContext,
) => Promise<ResultPostProcessValue> | ResultPostProcessValue;

export interface CloudWorkerOptions {
  readonly isActiveSubscriber?: ((accountId: string) => boolean) | undefined;
  readonly postProcessResult?: ResultPostProcessor | null | undefined;
  readonly moderation?: ModerationPort | undefined;
  readonly dailyFree?: DailyFreeConfig | undefined;
}

const evidenceSchema = z.object({ evidenceId: z.string().min(1), requestId: z.string().min(1),
  charge: z.enum(['charged', 'not-charged', 'refunded', 'unknown']),
  credits: z.number().int().positive().max(1_000_000_000).optional() });
export type BillingEvidence = z.infer<typeof evidenceSchema>;
const expiry = { expiryGraceMs: 3600_000, recordRetentionMs: 30 * 86400_000 };

interface SettleOptions {
  readonly lookupEnded?: boolean | undefined;
  readonly moderationOutput?: ModerationRecord | undefined;
}

export class CloudWorker {
  private readonly checkpoint: ((point: 'kept') => void) | undefined;
  private readonly isActiveSubscriber: (accountId: string) => boolean;
  private readonly postProcessResult: ResultPostProcessor | null | undefined;
  private readonly moderation: ModerationPort | undefined;
  private readonly dailyFree: DailyFreeConfig | undefined;

  constructor(
    private readonly jobs: CloudJobs,
    checkpointOrOptions?: ((point: 'kept') => void) | CloudWorkerOptions,
    options?: CloudWorkerOptions,
  ) {
    const resolved = typeof checkpointOrOptions === 'function' ? options : (checkpointOrOptions ?? options);
    this.checkpoint = typeof checkpointOrOptions === 'function' ? checkpointOrOptions : undefined;
    this.isActiveSubscriber = resolved?.isActiveSubscriber ?? (() => false);
    this.postProcessResult = resolved?.postProcessResult;
    this.moderation = resolved?.moderation ?? jobs.moderation;
    this.dailyFree = resolved?.dailyFree;
  }

  private pending(job: CloudJob, code: string, lookupEnded = false) {
    return this.jobs.store.transaction(() => {
      const latest = getJob(this.jobs.store, job.accountId, job.id);
      if (latest.settlement !== 'held') return jobView(latest);
      this.jobs.store.put('job', job.id, { ...latest, state: lookupEnded ? 'unknown' : latest.state, code, lookupEnded });
      return this.jobs.status(job.accountId, job.id);
    });
  }

  private regrantTrialShare(accountId: string, jobId: string) {
    const dailyCredits = this.dailyFree?.dailyCredits;
    regrantDailyFreeOnChargedFailure(this.jobs.store, this.jobs.wallet, accountId, jobId, {
      ...(dailyCredits !== undefined ? { dailyCredits } : {}),
      now: this.dailyFree?.now ?? this.jobs.now,
    });
  }

  private storedResultHash(job: CloudJob): string | undefined {
    if (job.enrollment?.isSheet) {
      const sheet = readEnrollmentSheetBytes(this.jobs.store, job.accountId, job.id, this.jobs.now());
      return sheet && detectImageMimeFromB64(sheet.bytes.toString('base64')) ? sheet.resultHash : undefined;
    }
    const saved = readResult(this.jobs.store, job.id);
    if (!saved) return undefined;
    const b64 = saved.bytes.toString('base64');
    const valid = job.kind === 'video' ? detectVideoMimeFromB64(b64) === 'video/mp4' : detectImageMimeFromB64(b64);
    return valid ? saved.hash : undefined;
  }

  private markPresetGenerated(job: CloudJob): boolean {
    if (!job.presetId || job.presetCounted) return Boolean(job.presetCounted);
    recordPresetGeneration(this.jobs.store, job.presetId, this.jobs.now());
    return true;
  }

  private settle(job: CloudJob, charged: number, success: boolean, code: string | null, evidenceId: string | null, options?: SettleOptions) {
    return this.jobs.store.transaction(() => {
      const latest = getJob(this.jobs.store, job.accountId, job.id);
      const resultHash = success ? this.storedResultHash(latest) : undefined;
      if (success && !resultHash) throw new CloudError('CLOUD_RESULT_REQUIRED');
      const moderation = options?.moderationOutput
        ? { ...latest.moderation, output: options.moderationOutput } : latest.moderation;
      if (success && resultHash && latest.settlement === 'committed') {
        const presetCounted = this.markPresetGenerated(latest);
        // 청구 증거와 다운로드가 경합해도 받은 결과를 게시한다. 이미 확정한 금액은 재차감하지 않는다.
        this.jobs.store.put('job', job.id, { ...latest, state: 'succeeded', resultHash,
          code: null, lookupEnded: true, ...(presetCounted ? { presetCounted: true } : {}), ...(moderation ? { moderation } : {}) });
        return this.jobs.status(job.accountId, job.id);
      }
      const earlyChargedFailure = !success && latest.settlement === 'committed' && latest.state === 'failed' && !latest.lookupEnded;
      if (latest.settlement !== 'held' && !earlyChargedFailure) {
        if (latest.chargedCredits !== charged || (success && latest.state !== 'succeeded')) throw new CloudError('CREDIT_TERMINAL_CONFLICT');
        return jobView(latest);
      }
      if (latest.settlement === 'held' && latest.chargeCredits > 0) this.jobs.wallet.settle(job.accountId, job.id, charged);
      const effectiveCharged = latest.settlement === 'held' ? charged : (latest.chargedCredits ?? charged);
      if (!success && effectiveCharged > 0) this.regrantTrialShare(job.accountId, job.id);
      const presetCounted = success ? this.markPresetGenerated(latest) : Boolean(latest.presetCounted);
      this.jobs.store.put('job', job.id, { ...latest, state: success ? 'succeeded' : 'failed',
        settlement: effectiveCharged ? 'committed' : 'released', chargedCredits: effectiveCharged, code, evidenceId,
        resultHash: resultHash ?? null, lookupEnded: options?.lookupEnded ?? (success || !effectiveCharged || latest.lookupEnded),
        ...(presetCounted ? { presetCounted: true } : {}),
        ...(moderation ? { moderation } : {}) });
      return this.jobs.status(job.accountId, job.id);
    });
  }

  private settleOutputUnavailable(job: CloudJob, outputRecord: ModerationRecord) {
    return this.jobs.store.transaction(() => {
      const latest = getJob(this.jobs.store, job.accountId, job.id);
      const moderation = { ...latest.moderation, output: outputRecord };
      if (latest.settlement === 'held') {
        if (latest.chargeCredits > 0) this.jobs.wallet.settle(job.accountId, job.id, 0);
      } else if (latest.settlement === 'committed' && latest.state === 'failed' && !latest.lookupEnded) {
        if (latest.chargeCredits > 0) this.jobs.wallet.refund(job.accountId, job.id);
      } else if (latest.settlement !== 'released') {
        return jobView(latest);
      }
      this.jobs.store.put('job', job.id, {
        ...latest, state: 'failed', settlement: 'released', chargedCredits: 0,
        code: 'MODERATION_UNAVAILABLE', evidenceId: 'moderation:output:error',
        resultHash: null, lookupEnded: true, moderation,
      });
      return this.jobs.status(job.accountId, job.id);
    });
  }

  private outputRejectCharge(job: CloudJob, billableUnits: string | null): number {
    if (billableUnits !== null) {
      const parsed = Number(billableUnits);
      if (Number.isFinite(parsed) && parsed === 0) return 0;
    }
    return this.jobs.quotes.finalCharge(job.quoteId, job.chargeCredits, billableUnits);
  }

  private successCharge(job: CloudJob): number {
    const evidence = this.jobs.store.get('fal-result-evidence', job.id,
      z.object({ requestId: z.string(), billableUnits: z.string().nullable() }));
    return this.jobs.quotes.finalCharge(job.quoteId, job.chargeCredits, evidence?.billableUnits ?? null);
  }

  async inspect(account: string, id: string) {
    const job = getJob(this.jobs.store, account, id);
    if (job.settlement !== 'released' && this.storedResultHash(job)) {
      return this.settle(job, this.successCharge(job), true, null, 'stored-result');
    }
    // 청구가 먼저 확정돼도 아직 조회 가능한 같은 fal ID의 결과는 GET으로 회수한다. POST는 반복하지 않는다.
    if (job.settlement !== 'held' && !(job.settlement === 'committed' && job.state === 'failed' && !job.lookupEnded)) return jobView(job);
    if (!job.ref || job.lookupEnded) return jobView(job);
    const signal = AbortSignal.timeout(30_000);
    let status;
    try { status = await this.jobs.port.status(job.ref, signal); }
    catch (error) {
      const failure = lookupFailure(error, receipt(job), this.jobs.now(), expiry);
      return this.pending(job, failure.code, failure.lookup === false);
    }
    if (status.state !== 'COMPLETED') return jobView(getJob(this.jobs.store, account, id));
    if (status.errorType) return this.verdict(job, jobFailure(status));
    this.jobs.store.transaction(() => {
      const current = getJob(this.jobs.store, account, id);
      this.jobs.store.put('job', id, { ...current, firstCompletedAt: current.firstCompletedAt ?? this.jobs.now() });
    });
    return this.collect(getJob(this.jobs.store, account, id), signal);
  }

  private verdict(job: CloudJob, verdict: ReturnType<typeof jobFailure>) {
    if (verdict.charge === 'none') return this.settle(job, 0, false, verdict.error.code, `verdict:${verdict.errorType}`, { lookupEnded: true });
    return this.pending(job, verdict.error.code, true);
  }

  private async processResult(
    job: CloudJob,
    bytes: Uint8Array,
    contentType: string,
    billableUnits: string | null,
  ): Promise<ResultPostProcessValue> {
    if (this.postProcessResult === null) return { bytes, contentType, watermarked: false };
    const projectedCharge = this.jobs.quotes.finalCharge(job.quoteId, job.chargeCredits, billableUnits);
    const watermark = job.enrollment?.isSheet ? false : shouldApplyWatermark({
      settledWithTrial: this.jobs.wallet.settledWithTrial(job.accountId, job.id, projectedCharge),
      activeSubscriber: this.isActiveSubscriber(job.accountId),
    });
    const processor = this.postProcessResult
      ?? (input => applyResultPostProcess(input.bytes, input.contentType, { watermark: input.watermark }));
    return processor({ bytes, contentType, watermark, accountId: job.accountId, jobId: job.id });
  }

  private async moderateOutput(
    job: CloudJob,
    bytes: Uint8Array,
    contentType: string,
    imageUrl: string,
    billableUnits: string | null,
  ): Promise<{ status: 'allowed'; record?: ModerationRecord } | { status: 'blocked'; view: ReturnType<typeof jobView> }> {
    if (!this.moderation) return { status: 'allowed' };
    const decision = await runOutputModeration(this.moderation, {
      bytes, contentType, imageUrl, accountId: job.accountId, jobId: job.id,
    }, this.jobs.now);
    const rejectMinorRisk = job.enrollment?.kind === 'body_sheet';
    const enforcement = enforceModeration(decision, { rejectMinorRisk });
    const record = buildModerationRecord(decision, [sha256Hex(bytes)], this.jobs.now());
    if (enforcement.outcome === 'allow') return { status: 'allowed', record };
    if (enforcement.code === 'MODERATION_UNAVAILABLE') {
      return { status: 'blocked', view: this.settleOutputUnavailable(job, record) };
    }
    const code = rejectMinorRisk && enforcement.minorRisk && decision.outcome === 'allow'
      ? 'MINOR_RISK_BODY_BLOCKED' : 'CONTENT_POLICY_REJECTED';
    const charged = this.outputRejectCharge(job, billableUnits);
    const view = this.settle(job, charged, false, code, 'moderation:output:reject',
      { lookupEnded: true, moderationOutput: record });
    return { status: 'blocked', view };
  }

  private storeCollectedResult(
    job: CloudJob,
    processed: ResultPostProcessValue,
    isImage: boolean,
    billableUnits: string | null,
    moderationOutput: ModerationRecord | undefined,
  ): void {
    if (job.enrollment?.isSheet && isImage) {
      saveEnrollmentSheet(this.jobs.store, {
        sheetId: job.id,
        accountId: job.accountId,
        kind: job.enrollment.kind as EnrollmentSheetKind,
        templateVersion: job.enrollment.templateVersion,
        bytes: processed.bytes,
        contentType: processed.contentType,
        moderationResult: 'allow',
        minorRisk: Boolean(job.enrollment.inputMinorRisk || moderationOutput?.minorRisk),
        nowMs: this.jobs.now(),
      });
      return;
    }
    keepResult(this.jobs.store, job.id, processed.bytes, processed.contentType,
      { requestId: job.ref!.requestId, billableUnits },
      isImage ? { watermarked: processed.watermarked } : undefined);
  }

  private async collect(job: CloudJob, signal: AbortSignal) {
    if (!job.ref) return jobView(job);
    let result;
    try { result = await this.jobs.port.result(job.ref, signal); }
    catch (error) {
      const verdict = resultVerdict(error);
      if (verdict) return this.verdict(job, verdict);
      const failure = lookupFailure(error, receipt(job), this.jobs.now(), expiry);
      return this.pending(job, failure.code, failure.lookup === false);
    }
    const image = result.images[0];
    if (!image || result.images.length !== 1) return this.pending(job, 'FAL_RESULT_NO_IMAGE');
    let file;
    try { file = await this.jobs.port.download(image.url, signal); }
    catch (error) {
      const failure = downloadFailure(error, receipt(job), this.jobs.now(), expiry);
      return this.pending(job, failure.code, failure.lookup === false);
    }
    const isVideo = job.kind === 'video';
    // 영상은 MP4 컨테이너만 받는다. 이미지 전용 출력 검열·후처리는 건너뛴다(입력 사진은 제출 전에 이미 검열했다).
    if (isVideo && detectVideoMimeFromB64(Buffer.from(file.bytes).toString('base64')) !== 'video/mp4') return this.pending(job, 'FAL_DOWNLOAD_FAILED');
    const rawContentType = isVideo ? 'video/mp4' : file.contentType ?? 'application/octet-stream';
    const isImage = !isVideo && Boolean(detectImageMimeFromB64(Buffer.from(file.bytes).toString('base64')));
    let moderationOutput: ModerationRecord | undefined;
    if (isImage) {
      const checked = await this.moderateOutput(job, file.bytes, rawContentType, image.url, result.billableUnits);
      if (checked.status === 'blocked') return checked.view;
      moderationOutput = checked.record;
    }
    const processed = isImage
      ? await this.processResult(job, file.bytes, rawContentType, result.billableUnits)
      : { bytes: file.bytes, contentType: rawContentType, watermarked: false };
    const kept = this.jobs.store.transaction(() => {
      const latest = getJob(this.jobs.store, job.accountId, job.id);
      if (latest.enrollment?.isSheet && (latest.enrollment.revision ?? '') !== enrollmentRevision(this.jobs.store, job.accountId)) return false;
      if (latest.settlement !== 'released' && latest.state !== 'succeeded') {
        this.storeCollectedResult(latest, processed, isImage, result.billableUnits, moderationOutput);
      }
      return true;
    });
    if (!kept) return this.settle(job, this.jobs.quotes.finalCharge(job.quoteId, job.chargeCredits, result.billableUnits), false,
      'ENROLLMENT_DELETED', 'enrollment-deleted', { lookupEnded: true });
    this.checkpoint?.('kept'); // 수신 바이트를 검증·정산 전에 내구 보관한 중단점.
    const keptB64 = Buffer.from(processed.bytes).toString('base64');
    if (isVideo ? detectVideoMimeFromB64(keptB64) !== 'video/mp4' : !detectImageMimeFromB64(keptB64)) return this.pending(job, 'FAL_DOWNLOAD_FAILED');
    return this.settle(job, this.successCharge(job), true, null, 'stored-result',
      moderationOutput ? { moderationOutput } : undefined);
  }

  /** 공개 HTTP 입력이 아니다. 실측한 건별 증거 어댑터/운영 대사에서만 주입한다. */
  applyBilling(account: string, id: string, evidence: BillingEvidence, options: { noRef?: boolean } = {}) {
    evidenceSchema.parse(evidence);
    const job = getJob(this.jobs.store, account, id);
    // 제출 ref가 없는 작업은 운영자가 명시한 not-charged(증거 requestId=작업 id)로만 풀 수 있다. 과금 확정은 ref가 있어야 한다.
    const refless = !job.ref && options.noRef === true && job.state === 'unknown'
      && evidence.charge === 'not-charged' && evidence.requestId === job.id;
    if (!evidence.evidenceId || !(refless || (job.ref && !options.noRef && evidence.requestId === job.ref.requestId))) throw new CloudError('CREDIT_EVIDENCE_MISMATCH');
    this.jobs.store.transaction(() => {
      const key = JSON.stringify([id, evidence.evidenceId]);
      const previous = this.jobs.store.get('billing-evidence', key, evidenceSchema);
      if (previous && JSON.stringify(previous) !== JSON.stringify(evidence)) throw new CloudError('CREDIT_EVIDENCE_CONFLICT');
      if (!previous) this.jobs.store.insert('billing-evidence', key, evidence);
    });
    switch (evidence.charge) {
      case 'unknown': return jobView(job);
      case 'not-charged': return this.settle(job, 0, false, job.code === 'CONTENT_POLICY_REJECTED' ? job.code : 'CLOUD_NOT_CHARGED', evidence.evidenceId);
      case 'refunded': return this.jobs.store.transaction(() => {
        const current = getJob(this.jobs.store, account, id);
        if (current.settlement === 'held') return this.settle(current, 0, false, 'CLOUD_REFUNDED', evidence.evidenceId);
        this.jobs.wallet.refund(account, id);
        this.jobs.store.put('job', id, { ...current, settlement: 'released', chargedCredits: 0, code: 'CLOUD_REFUNDED', evidenceId: evidence.evidenceId });
        return this.jobs.status(account, id);
      });
      case 'charged': {
        const credits = evidence.credits ?? job.chargeCredits;
        if (credits > job.chargeCredits) return this.pending(job, 'CREDIT_COST_EXCEEDS_RESERVATION', true);
        return this.settle(job, credits, false, job.code === 'CONTENT_POLICY_REJECTED' ? job.code : 'CLOUD_CHARGED_WITHOUT_RESULT', evidence.evidenceId);
      }
    }
  }

  async cancel(account: string, id: string) {
    const job = this.jobs.store.transaction(() => {
      const current = getJob(this.jobs.store, account, id);
      if (current.settlement !== 'held') return current;
      this.jobs.store.put('job', id, { ...current, cancelRequested: true });
      return current;
    });
    if (job.ref && job.settlement === 'held') {
      // 취소 ACK는 처리 전 거절/미과금 증거가 아니다. 정산은 후속 GET 또는 청구 증거만 한다.
      await this.jobs.port.cancel(job.ref, AbortSignal.timeout(5000));
    }
    return this.jobs.status(account, id);
  }
}

function receipt(job: CloudJob) {
  return { submittedAt: job.submittedAt ?? 0, lifecycleSeconds: job.lifecycleSeconds,
    ...(job.firstCompletedAt === null ? {} : { firstCompletedAt: job.firstCompletedAt }) };
}
