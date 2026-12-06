import { createHash } from 'node:crypto';
import { kieImagePayload, type KieImageInput } from './schema.js';
import type { KieReceipt, KieTaskStore, KieRecovery } from './taskStore.js';
import { ownProcessStartTime } from '../engine/processIdentity.js';
const API = 'https://api.kie.ai/api/v1/jobs/';
export class KieError extends Error {
  /** `failed`: the request never reached createTask, so nothing was produced or billed (the ledger records it as a plain failure). */
  constructor(public code: string, public taskId?: string, public outcome?: 'failed') { super(code); }
}
const PRIVATE_HOST = /(^localhost$|\.local$|\.localhost$|^[\d.]+$|:)/i;
function resultUrl(value: unknown): string {
  if (typeof value !== 'string') throw new KieError('KIE_RESULT_INVALID');
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.port
    || PRIVATE_HOST.test(url.hostname)) throw new KieError('KIE_RESULT_INVALID');
  return url.href;
}
export interface KieTransport {
  apiKey: string;
  // The server owner supplies the transport; fixtures inject a network-free mock.
  fetch: typeof fetch;
  store: KieTaskStore;
  downloadImage?: (url: string, signal?: AbortSignal) => Promise<Uint8Array>;
}
async function body(response: Response, taskId?: string): Promise<Record<string, unknown>> {
  if (!response.ok) throw new KieError('KIE_HTTP_ERROR', taskId);
  let value: Record<string, unknown>;
  try { value = await response.json() as Record<string, unknown>; } catch { throw new KieError('KIE_RESPONSE_INVALID', taskId); }
  if (!value || value.code !== 200) throw new KieError('KIE_BODY_ERROR', taskId);
  return value;
}
export function createKieClient({ apiKey, fetch: transport, store, downloadImage }: KieTransport) {
  const headers = { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' };
  async function existing(requestId: string, fingerprint?: string): Promise<KieReceipt> {
    const receipt = await store.read(requestId);
    if (!receipt || (fingerprint && receipt.fingerprint !== fingerprint)) throw new KieError('KIE_REQUEST_CONFLICT');
    if (!receipt.taskId) throw new KieError(receipt.status === 'failed' ? 'KIE_SUBMISSION_FAILED' : 'KIE_SUBMISSION_UNKNOWN');
    return receipt;
  }
  return {
    receipt: (requestId: string) => store.read(requestId),
    async resume(requestId: string, signal?: AbortSignal): Promise<KieReceipt> {
      const receipt = await existing(requestId);
      return receipt.status === 'success' || receipt.status === 'failed' ? receipt : this.query(requestId, signal);
    },
    /**
     * `beforeCreateTask` runs once the receipt is reserved, right before createTask: the caller starts its time budget for the task there. A repeat of a
     * request that already has a receipt neither reaches createTask a second time nor starts the budget.
     */
    async submit(requestId: string, input: KieImageInput, signal?: AbortSignal, recovery?: KieRecovery, beforeCreateTask?: () => void): Promise<KieReceipt> {
      if (!requestId || !apiKey) throw new KieError('KIE_NOT_CONFIGURED');
      const payload = kieImagePayload(input);
      const fingerprint = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
      const startedAt = ownProcessStartTime();
      const receipt: KieReceipt = { requestId, fingerprint, status: 'submitting', ownerPid: process.pid,
        ...(startedAt === null ? {} : { ownerStartedAt: startedAt }), ...(recovery ? { recovery } : {}) };
      if (!await store.reserve(receipt)) return existing(requestId, fingerprint);
      beforeCreateTask?.();
      try {
        const response = await transport(`${API}createTask`, { method: 'POST', redirect: 'error', headers, body: JSON.stringify(payload), signal: signal ?? null });
        const data = await body(response);
        const task = data.data as { taskId?: unknown } | undefined;
        if (typeof task?.taskId !== 'string' || !task.taskId) throw new KieError('KIE_RESPONSE_INVALID');
        receipt.taskId = task.taskId; receipt.status = 'accepted';
        await store.write(receipt);
        return receipt;
      } catch (error) {
        receipt.status = error instanceof KieError && error.code === 'KIE_BODY_ERROR' ? 'failed' : 'unknown';
        await store.write(receipt);
        throw new KieError(receipt.status === 'failed' ? 'KIE_SUBMISSION_FAILED' : 'KIE_SUBMISSION_UNKNOWN', receipt.taskId);
      }
    },
    async query(requestId: string, signal?: AbortSignal): Promise<KieReceipt> {
      const receipt = await existing(requestId);
      const response = await transport(`${API}recordInfo?taskId=${encodeURIComponent(receipt.taskId!)}`, { headers, redirect: 'error', signal: signal ?? null });
      const value = await body(response, receipt.taskId), data = value.data as { taskId?: unknown; state?: unknown; resultJson?: unknown } | undefined;
      if (!data || data.taskId !== receipt.taskId || !['waiting','queuing','generating','success','fail'].includes(String(data.state))) {
        throw new KieError('KIE_TASK_MISMATCH', receipt.taskId);
      }
      if (data.state === 'success') {
        let urls: unknown;
        try { urls = (JSON.parse(typeof data.resultJson === 'string' ? data.resultJson : '') as { resultUrls?: unknown }).resultUrls; } catch { throw new KieError('KIE_RESULT_INVALID', receipt.taskId); }
        if (!Array.isArray(urls) || urls.length === 0) throw new KieError('KIE_RESULT_INVALID', receipt.taskId);
        receipt.resultUrls = urls.map(resultUrl); receipt.status = 'success';
      } else receipt.status = data.state === 'fail' ? 'failed' : 'accepted';
      await store.write(receipt);
      return receipt;
    },
    async download(requestId: string, index = 0, signal?: AbortSignal): Promise<Uint8Array> {
      const receipt = await existing(requestId);
      const url = receipt.resultUrls?.[index];
      if (receipt.status !== 'success' || !url) throw new KieError('KIE_RESULT_NOT_READY', receipt.taskId);
      if (downloadImage) return downloadImage(resultUrl(url), signal);
      // CDN download never receives the provider's Authorization header.
      const response = await transport(resultUrl(url), { signal: signal ?? null, redirect: 'error' });
      if (!response.ok || !/^image\//i.test(response.headers.get('content-type') ?? '')) throw new KieError('KIE_DOWNLOAD_FAILED', receipt.taskId);
      return new Uint8Array(await response.arrayBuffer());
    },
  };
}
