import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { cloudMpwRequestSchema, cloudMpwViewSchema, type CloudMpwInput } from '../shared/cloud/mpw.js';
import { cloudQuoteSchema } from '../shared/cloud/jobs.js';
import { parseMpwFinal, MpwError } from '../lib/mpw/service.js';
import { hashCanonical } from '../lib/engine/hash.js';
import type { MpwReference } from '../lib/mpw/references.js';
import type { CloudStore } from './store.js';
import type { CloudWallet } from './wallet.js';
import { prepareCloudMpw, mpwCost, normalizedPromptDigest, type MpwPricePolicy } from './mpwPolicy.js';
import { mpwQuoteSchema, mpwJobSchema, textReceiptSchema, ownedMpw, type MpwJob, type TextReceipt } from './mpwStore.js';
import { CloudError } from './errors.js';
import { mkdir } from 'node:fs/promises';
import { saveReceived, loadReceived } from '../lib/engine/receivedStore.js';

export interface MpwTextPort {
  invoke(input: { systemPrompt: string; content: string; references: MpwReference[]; modelId: string;
    maxOutputTokens: number; inputTokenLimit: number; signal: AbortSignal }): Promise<TextReceipt>;
}
export class MpwPreflightRefusal extends Error {
  readonly charge = 'none';
}
export class CloudMpw {
  private readonly now: () => number;
  constructor(private readonly store: CloudStore, private readonly wallet: CloudWallet, private readonly port: MpwTextPort,
    private readonly policy: MpwPricePolicy,
    private readonly recovery: { directory: string; now?: () => number; checkpoint?: (point: 'text-kept') => void }) {
    this.now = recovery.now ?? Date.now;
  }
  async quote(accountId: string, input: CloudMpwInput) {
    const prepared = await prepareCloudMpw(input, this.policy);
    const quote = { quoteId: randomUUID(), accountId, usedBy: null, inputDigest: prepared.inputDigest,
      policyVersion: prepared.policyVersion, chargeCredits: prepared.chargeCredits,
      expiresAt: this.now() + 300_000, basis: 'upper-bound' as const };
    this.store.insert('mpw-quote', quote.quoteId, quote);
    return { quote: cloudQuoteSchema.parse(quote), balance: this.wallet.balance(accountId) };
  }
  async execute(account: string, raw: unknown) {
    const request = cloudMpwRequestSchema.parse(raw), key = JSON.stringify([account, request.clientAttemptId]);
    const previous = this.store.get('mpw-attempt', key, z.string());
    if (previous) {
      const job = ownedMpw(this.store, account, previous);
      if (job.inputDigest !== hashCanonical(request.input)) throw new CloudError('CLOUD_ATTEMPT_CONFLICT');
      return this.status(account, previous);
    }
    const prepared = await prepareCloudMpw(request.input, this.policy);
    await mkdir(this.recovery.directory, { recursive: true, mode: 0o700 });
    const claimed = this.claim(account, request.clientAttemptId, request.quoteId, key, prepared);
    if (!claimed.created) return this.status(account, claimed.job.id);
    const job = claimed.job;
    let receipt: TextReceipt;
    try {
      receipt = await this.port.invoke({ systemPrompt: prepared.systemPrompt, content: prepared.content,
        references: prepared.references, modelId: this.policy.modelId, inputTokenLimit: prepared.inputTokenLimit,
        maxOutputTokens: this.policy.maxOutputTokens, signal: AbortSignal.timeout(120_000) });
    } catch (error) { return this.failedCall(job, error); }
    // I2: 텍스트 응답도 과금 결과다. 해석·정산 전에 내구 보관하고 실패해도 지우지 않는다.
    await saveReceived(this.recovery.directory, job.id, [{
      b64: Buffer.from(JSON.stringify(receipt)).toString('base64'), ext: 'json', meta: {},
    }]);
    this.store.insert('mpw-receipt', job.id, receipt);
    this.recovery.checkpoint?.('text-kept');
    return this.recover(account, job.id);
  }
  private claim(account: string, attempt: string, quoteId: string, key: string, prepared: Awaited<ReturnType<typeof prepareCloudMpw>>) {
    return this.store.transaction(() => {
      const previous = this.store.get('mpw-attempt', key, z.string());
      if (previous) {
        const job = ownedMpw(this.store, account, previous);
        if (job.inputDigest !== prepared.inputDigest) throw new CloudError('CLOUD_ATTEMPT_CONFLICT');
        return { job, created: false };
      }
      const quote = this.store.get('mpw-quote', quoteId, mpwQuoteSchema);
      if (!quote || quote.accountId !== account || quote.usedBy || quote.expiresAt <= this.now()
        || quote.inputDigest !== prepared.inputDigest || quote.policyVersion !== prepared.policyVersion) throw new CloudError('MPW_QUOTE_CHANGED');
      const id = randomUUID();
      this.wallet.reserve(account, id, quote.chargeCredits);
      const job: MpwJob = { id, accountId: account, clientAttemptId: attempt, inputDigest: prepared.inputDigest,
        state: 'submitting', settlement: 'held', chargedCredits: null, finalPrompt: null, code: null,
        chargeCredits: quote.chargeCredits, inputTokenLimit: prepared.inputTokenLimit, outputTokenLimit: this.policy.maxOutputTokens,
        pricePolicy: this.policy, normalizedInputDigest: normalizedPromptDigest(prepared.input.input) };
      this.store.insert('mpw-job', id, job); this.store.insert('mpw-attempt', key, id);
      this.store.put('mpw-quote', quoteId, { ...quote, usedBy: id });
      return { job, created: true };
    });
  }
  private failedCall(job: MpwJob, error: unknown) {
    return this.store.transaction(() => {
      // 이 오류는 호출 어댑터가 처리 전 거절을 증명할 때만 쓴다. 모든 다른 오류·취소는 예약 유지다.
      const refused = error instanceof MpwPreflightRefusal;
      if (refused) this.wallet.settle(job.accountId, job.id, 0);
      this.store.put('mpw-job', job.id, { ...job, state: refused ? 'failed' : 'unknown',
        settlement: refused ? 'released' : 'held', chargedCredits: refused ? 0 : null,
        code: refused ? 'MPW_NOT_SENT' : 'MPW_SUBMISSION_UNKNOWN' });
      return this.status(job.accountId, job.id);
    });
  }
  async recover(account: string, id: string) {
    const job = ownedMpw(this.store, account, id);
    if (job.settlement !== 'held') return this.status(account, id);
    let receipt = this.store.get('mpw-receipt', id, textReceiptSchema);
    if (!receipt) {
      const kept = await loadReceived(this.recovery.directory, id);
      if (kept?.length === 1 && kept[0]) {
        receipt = textReceiptSchema.parse(JSON.parse(Buffer.from(kept[0].b64, 'base64').toString('utf8')));
        const recovered = receipt;
        this.store.transaction(() => {
          if (!this.store.get('mpw-receipt', id, textReceiptSchema)) this.store.insert('mpw-receipt', id, recovered);
        });
      }
    }
    if (!receipt) {
      return this.store.transaction(() => {
        const latest = ownedMpw(this.store, account, id);
        if (latest.settlement === 'held') this.store.put('mpw-job', id, { ...latest, state: 'unknown', code: 'MPW_SUBMISSION_UNKNOWN' });
        return this.status(account, id); // 조회 기능 없는 글 호출은 자동 재전송하지 않는다.
      });
    }
    const charged = mpwCost(job.pricePolicy, receipt.inputTokens, receipt.outputTokens);
    if (charged > job.chargeCredits || receipt.inputTokens > job.inputTokenLimit || receipt.outputTokens > job.outputTokenLimit) {
      this.store.put('mpw-job', id, { ...job, state: 'unknown', code: 'MPW_USAGE_EXCEEDS_QUOTE' });
      return this.status(account, id);
    }
    let finalPrompt: string | null = null, code: string | null = null;
    try {
      const final = parseMpwFinal(receipt.content);
      if (normalizedPromptDigest(final) === job.normalizedInputDigest) throw new MpwError('MPW_INVALID_FINAL', '원문과 같은 결과');
      finalPrompt = final;
    }
    catch (error) { if (!(error instanceof MpwError)) throw error; code = error.code; }
    return this.store.transaction(() => {
      this.wallet.settle(account, id, charged);
      this.store.put('mpw-job', id, { ...job, state: finalPrompt === null ? 'failed' : 'succeeded',
        settlement: charged ? 'committed' : 'released', chargedCredits: charged, finalPrompt, code });
      return this.status(account, id);
    });
  }
  status(account: string, id: string) { return cloudMpwViewSchema.parse(ownedMpw(this.store, account, id)); }
  byAttempt(account: string, attempt: string) {
    const id = this.store.get('mpw-attempt', JSON.stringify([account, attempt]), z.string());
    if (!id) throw new CloudError('MPW_JOB_NOT_FOUND', 404);
    return this.status(account, id);
  }
  async recoverAll() {
    for (const job of this.store.list('mpw-job', mpwJobSchema)) if (job.settlement === 'held') await this.recover(job.accountId, job.id);
  }
}
