import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { cloudTemplatedJobRequestSchema } from '../shared/cloud/enrollment.js';
import { cloudAnyJobRequestSchema, type CloudJobInput } from '../shared/cloud/jobs.js';
import type { CloudStore } from './store.js';
import type { CloudWallet } from './wallet.js';
import { CloudQuotes, inputDigest, buildJobPlan, promptOf, referenceMaxB64BytesForEnrollment } from './quotes.js';
import { getJob, jobKey, jobSchema, jobView, type CloudJob } from './jobStore.js';
import {
  claimEnrollmentAttempt, getEnrollmentAllowance, moderateEnrollmentInputPerCut,
  type CloudEnrollmentService,
} from './enrollment.js';
import { CloudError } from './errors.js';
import type { FalQueuePort } from '../lib/fal/types.js';
import { submissionFailure } from '../lib/fal/failure.js';
import { enrollmentRevision } from './enrollmentStore.js';
import {
  buildModerationRecord, enforceModeration, hashModerationImages, runInputModeration,
  type ModerationPort, type ModerationRecord,
} from './moderation.js';

export interface CloudJobsOptions {
  readonly checkpoint?: ((point: 'submitting' | 'ack') => void) | undefined;
  readonly moderation?: ModerationPort | undefined;
  readonly enrollment?: CloudEnrollmentService | undefined;
}
type PreparedModeration = { readonly record: ModerationRecord; readonly inputMinorRisk: boolean };
type PreparedCreate = {
  readonly clientAttemptId: string;
  readonly quoteId: string;
  readonly input: CloudJobInput;
  readonly digest: string;
  readonly skipTrial: boolean | undefined;
  readonly presetId?: string | undefined;
  readonly enrollment: CloudJob['enrollment'];
};

export class CloudJobs {
  readonly moderation: ModerationPort | undefined;
  readonly enrollment: CloudEnrollmentService | undefined;
  private readonly checkpoint: ((point: 'submitting' | 'ack') => void) | undefined;
  private readonly moderating = new Map<string, Promise<PreparedModeration | undefined>>();

  constructor(
    readonly store: CloudStore,
    readonly wallet: CloudWallet,
    readonly quotes: CloudQuotes,
    readonly port: FalQueuePort,
    readonly now: () => number,
    readonly lifecycleSeconds = 86400,
    checkpointOrOptions?: ((point: 'submitting' | 'ack') => void) | CloudJobsOptions,
    options?: CloudJobsOptions,
  ) {
    const resolved = typeof checkpointOrOptions === 'function' ? options : (checkpointOrOptions ?? options);
    this.checkpoint = typeof checkpointOrOptions === 'function' ? checkpointOrOptions : resolved?.checkpoint;
    this.moderation = resolved?.moderation;
    this.enrollment = resolved?.enrollment;
  }

  private async parseJobRequest(account: string, raw: unknown): Promise<PreparedCreate> {
    if (raw && typeof raw === 'object' && 'input' in raw && raw.input && typeof raw.input === 'object' && 'template' in raw.input) {
      if (!this.enrollment) throw new CloudError('CLOUD_TEMPLATE_UNSUPPORTED', 400);
      const req = cloudTemplatedJobRequestSchema.parse(raw);
      const resolved = await this.enrollment.resolveTemplatedInput(account, req.input);
      return {
        clientAttemptId: req.clientAttemptId,
        quoteId: req.quoteId,
        input: resolved.concreteInput,
        digest: resolved.digest,
        skipTrial: resolved.isSheet ? true : req.skipTrial,
        ...(resolved.presetId ? { presetId: resolved.presetId } : {}),
        enrollment: {
          kind: resolved.kind,
          templateVersion: resolved.templateVersion,
          isSheet: resolved.isSheet,
          ...(resolved.sourceSheetId ? { sourceSheetId: resolved.sourceSheetId } : {}),
          ...(resolved.sheetId ? { sheetId: resolved.sheetId } : {}),
        },
      };
    }
    const req = cloudAnyJobRequestSchema.parse(raw);
    return {
      clientAttemptId: req.clientAttemptId,
      quoteId: req.quoteId,
      input: req.input,
      digest: inputDigest(req.input),
      skipTrial: req.skipTrial,
      ...(req.input.kind === 'image' && req.input.presetId ? { presetId: req.input.presetId } : {}),
      enrollment: undefined,
    };
  }

  private reserveOrClaimJob(account: string, prepared: PreparedCreate): CloudJob {
    return this.store.transaction(() => {
      const previous = this.store.get('job-attempt', jobKey(account, prepared.clientAttemptId), z.string());
      if (previous) {
        const existing = getJob(this.store, account, previous);
        if (existing.inputDigest !== prepared.digest || Boolean(existing.skipTrial) !== Boolean(prepared.skipTrial)) {
          throw new CloudError('CLOUD_ATTEMPT_CONFLICT');
        }
        return existing;
      }
      const id = randomUUID();
      const quote = this.quotes.consume(account, prepared.quoteId, prepared.input, id, {
        digest: prepared.digest,
        isSheet: prepared.enrollment?.isSheet ?? false,
        templateVersion: prepared.enrollment?.templateVersion,
      });
      if (quote.chargeCredits > 0) {
        this.wallet.reserve({
          accountId: account,
          requestId: id,
          amount: quote.chargeCredits,
          ...(prepared.skipTrial === undefined ? {} : { skipTrial: prepared.skipTrial }),
        });
      } else if (prepared.enrollment?.isSheet) {
        const allowance = getEnrollmentAllowance(this.store, account);
        if (allowance.remainingSheets <= 0) throw new CloudError('ENROLLMENT_SHEET_LIMIT_EXCEEDED', 429);
        if (allowance.remainingAttempts <= 0) throw new CloudError('ENROLLMENT_ATTEMPT_LIMIT_EXCEEDED', 429);
      }
      const fresh: CloudJob = {
        id, accountId: account, clientAttemptId: prepared.clientAttemptId, inputDigest: prepared.digest,
        ...(prepared.skipTrial === undefined ? {} : { skipTrial: prepared.skipTrial }),
        kind: quote.kind ?? prepared.input.kind,
        ...(prepared.presetId ? { presetId: prepared.presetId } : {}),
        ...(prepared.enrollment ? { enrollment: { ...prepared.enrollment, revision: enrollmentRevision(this.store, account) } } : {}),
        quoteId: quote.quoteId, state: 'reserved', settlement: 'held', chargeCredits: quote.chargeCredits, chargedCredits: null,
        code: null, ref: null, submittedAt: null, firstCompletedAt: null, cancelRequested: false, lookupEnded: false,
        lifecycleSeconds: this.lifecycleSeconds, resultHash: null, evidenceId: null,
      };
      this.store.insert('job', id, fresh);
      this.store.insert('job-attempt', jobKey(account, prepared.clientAttemptId), id);
      return fresh;
    });
  }

  async create(account: string, raw: unknown) {
    const revision = enrollmentRevision(this.store, account);
    const prepared = await this.parseJobRequest(account, raw);
    const plan = await buildJobPlan(prepared.input, referenceMaxB64BytesForEnrollment(prepared.enrollment?.kind));
    if (prepared.enrollment && revision !== enrollmentRevision(this.store, account)) throw new CloudError('ENROLLMENT_DELETED');
    const job = this.reserveOrClaimJob(account, prepared);
    await this.submitOnce(job, plan, prepared.input);
    return jobView(getJob(this.store, account, job.id));
  }

  private async prepareInputModeration(job: CloudJob, input: CloudJobInput): Promise<PreparedModeration | undefined> {
    const active = this.moderating.get(job.id);
    if (active) return active;
    const task = (async () => {
      if (job.enrollment) {
        const gate = await moderateEnrollmentInputPerCut(this.moderation!, {
          kind: job.enrollment.kind, prompt: promptOf(input), images: input.images,
          accountId: job.accountId, jobId: job.id, now: this.now,
        });
        if (!gate.allowed) {
          this.rejectUncheckedInput(job, gate.code ?? 'CONTENT_POLICY_REJECTED', gate.record);
          return undefined;
        }
        return { record: gate.record, inputMinorRisk: gate.minorRisk };
      }
      const decision = await runInputModeration(this.moderation!, {
        prompt: promptOf(input), images: input.images, accountId: job.accountId, jobId: job.id,
      }, this.now);
      const enforcement = enforceModeration(decision);
      const record = buildModerationRecord(decision, hashModerationImages(input.images), this.now());
      if (enforcement.outcome !== 'allow') {
        this.rejectUncheckedInput(job, enforcement.code, record);
        return undefined;
      }
      return { record, inputMinorRisk: enforcement.minorRisk };
    })().finally(() => { this.moderating.delete(job.id); });
    this.moderating.set(job.id, task);
    return task;
  }

  private rejectUncheckedInput(job: CloudJob, code: string, inputRecord?: ModerationRecord) {
    this.store.transaction(() => {
      const current = getJob(this.store, job.accountId, job.id);
      if (current.state !== 'reserved') return;
      if (current.chargeCredits > 0) this.wallet.settle(job.accountId, job.id, 0);
      this.store.put('job', job.id, {
        ...current, state: 'failed', settlement: 'released', chargedCredits: 0,
        code, lookupEnded: true,
        ...(inputRecord ? { moderation: { ...current.moderation, input: inputRecord } } : {}),
      });
    });
  }

  private claimSubmitting(job: CloudJob, preparedMod?: PreparedModeration): boolean {
    try {
      return this.store.transaction(() => {
        const current = getJob(this.store, job.accountId, job.id);
        if (current.state !== 'reserved') return false;
        if (current.enrollment && (current.enrollment.revision ?? '') !== enrollmentRevision(this.store, job.accountId)) {
          this.rejectUncheckedInput(job, 'ENROLLMENT_DELETED');
          return false;
        }
        if (current.enrollment?.isSheet && current.chargeCredits === 0) {
          claimEnrollmentAttempt(this.store, job.accountId, this.now(), true);
        }
        const enrollment = current.enrollment && preparedMod
          ? { ...current.enrollment, inputMinorRisk: preparedMod.inputMinorRisk }
          : current.enrollment;
        this.store.put('job', job.id, {
          ...current, state: 'submitting', submittedAt: this.now(),
          ...(enrollment ? { enrollment } : {}),
          ...(preparedMod ? { moderation: { ...current.moderation, input: preparedMod.record } } : {}),
        });
        return true;
      });
    } catch (error) {
      if (error instanceof CloudError && (error.code === 'ENROLLMENT_SHEET_LIMIT_EXCEEDED' || error.code === 'ENROLLMENT_ATTEMPT_LIMIT_EXCEEDED')) {
        this.rejectUncheckedInput(job, error.code);
        return false;
      }
      throw error;
    }
  }

  private async submitOnce(job: CloudJob, plan: Awaited<ReturnType<typeof buildJobPlan>>, input: CloudJobInput) {
    if (getJob(this.store, job.accountId, job.id).state !== 'reserved') return;
    let preparedMod: PreparedModeration | undefined;
    if (this.moderation) {
      preparedMod = await this.prepareInputModeration(job, input);
      if (!preparedMod) return;
    }
    if (!this.claimSubmitting(job, preparedMod)) return; // 불확실한 POST는 재전송하지 않는다.
    this.checkpoint?.('submitting');
    let ref;
    try {
      ref = await this.port.submit({ ...plan, options: { startTimeoutSeconds: 300, lifecycleSeconds: job.lifecycleSeconds },
        signal: AbortSignal.timeout(30_000) });
    } catch (error) {
      const failure = submissionFailure(error);
      this.store.transaction(() => {
        const current = getJob(this.store, job.accountId, job.id), refused = failure.outcome === 'failed';
        if (refused && current.chargeCredits > 0) this.wallet.settle(job.accountId, job.id, 0);
        this.store.put('job', job.id, { ...current, state: refused ? 'failed' : 'unknown',
          settlement: refused ? 'released' : 'held', chargedCredits: refused ? 0 : null, code: failure.code });
      });
      return;
    }
    // 접수 증거는 실패 정산과 분리한다. DB 실패 시 submitting을 유지하며 POST를 다시 보내지 않는다.
    this.checkpoint?.('ack');
    this.store.put('job', job.id, { ...getJob(this.store, job.accountId, job.id), ref, state: 'accepted' });
    if (getJob(this.store, job.accountId, job.id).cancelRequested) await this.port.cancel(ref, AbortSignal.timeout(5000));
  }

  status(account: string, id: string) { return jobView(getJob(this.store, account, id)); }

  byAttempt(account: string, attempt: string) {
    const id = this.store.get('job-attempt', jobKey(account, attempt), z.string());
    if (!id) throw new CloudError('CLOUD_JOB_NOT_FOUND', 404);
    return this.status(account, id);
  }

  /** 프로세스 독점 기동 복구에서만 호출한다. 살아 있는 워커와 함께 실행하지 않는다. */
  recover() {
    this.store.transaction(() => {
      this.store.removeByIds('enrollment-direct', this.store.listIds('enrollment-direct'));
      for (const job of this.store.list('job', jobSchema)) {
        if (job.state !== 'submitting' && job.state !== 'reserved') continue;
        const notSent = job.state === 'reserved';
        if (notSent && job.chargeCredits > 0) this.wallet.settle(job.accountId, job.id, 0);
        this.store.put('job', job.id, { ...job, state: notSent ? 'failed' : 'unknown',
          settlement: notSent ? 'released' : 'held', chargedCredits: notSent ? 0 : null, code: 'CLOUD_RESTARTED' });
      }
    });
  }
}
export type { CloudJobInput };
