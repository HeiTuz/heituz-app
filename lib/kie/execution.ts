import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { listJobs, updateJobAdmission } from '../inflight.js';
import type { RuntimeContext } from '../runtimeContext.js';
import type { ImageExecutionRequest, SingleImageExecutionResult } from '../providers/execution/types.js';
import { KieError, type createKieClient } from './client.js';
import { kieSizeOptions } from './options.js';
import type { KieReceipt } from './taskStore.js';

export type Client = ReturnType<typeof createKieClient>;
export function checkpoint(receipt: KieReceipt, request?: Pick<ImageExecutionRequest, 'onAccepted'>) {
  if (receipt.taskId) request?.onAccepted?.({ taskId: receipt.taskId });
  const job = listJobs().find(entry => entry.requestId === receipt.requestId);
  if (job) updateJobAdmission(receipt.requestId, { prompt: job.prompt,
    meta: { ...job.meta, kie: { taskId: receipt.taskId, state: receipt.status } } });
}
export async function queryTask(client: Client, id: string, signal: AbortSignal) {
  // GET-only recovery. A transient status failure never retries createTask.
  for (let attempt = 0; ; attempt++) {
    try { return await client.query(id, signal); }
    catch (error) {
      signal.throwIfAborted();
      if (attempt >= 2 || (error instanceof KieError && !['KIE_HTTP_ERROR'].includes(error.code))) throw error;
      await delay(250 * (attempt + 1), undefined, { signal });
    }
  }
}
/**
 * The time budget of one request (400 s unless a fixture says otherwise), counted from createTask on and not from the start of the request: whatever comes
 * before it (reserving the receipt) must not leave the accepted task too little time to be polled. Aborts with a `TimeoutError`, like `AbortSignal.timeout`,
 * so the classifier reads it the same way.
 */
export function requestBudget(ms: number) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    signal: controller.signal,
    start() {
      timer ??= setTimeout(() => controller.abort(new DOMException('The operation timed out.', 'TimeoutError')), ms);
      timer.unref();
    },
    stop() { clearTimeout(timer); },
  };
}
export async function executeKieImage(ctx: RuntimeContext, client: Client,
  request: ImageExecutionRequest): Promise<SingleImageExecutionResult> {
  if (!['classic', 'node'].includes(request.surface) || request.references.length
    || (request.surface === 'node' && request.sourceImage)) throw new KieError('KIE_SURFACE_UNSUPPORTED');
  const options = kieSizeOptions(request.options.size,request.options.model);
  if (!options) throw new KieError('KIE_SIZE_INVALID');
  const id = request.requestId ?? randomUUID();
  const budget = requestBudget(ctx.kieRequestBudgetMs ?? 400_000);
  const signal = AbortSignal.any([request.signal, budget.signal]);
  try { return await runTask(ctx, client, request, id, options, signal, budget.start); } finally { budget.stop(); }
}
async function runTask(ctx: RuntimeContext, client: Client, request: ImageExecutionRequest, id: string,
  options: NonNullable<ReturnType<typeof kieSizeOptions>>, signal: AbortSignal, startBudget: () => void): Promise<SingleImageExecutionResult> {
  let receipt: KieReceipt;
  try {
    if (request.resumeKieTask) { startBudget(); receipt = await client.resume(id, signal); }
    else {
      receipt = await client.submit(id, { model:request.options.model,prompt: request.prompt, ...options }, signal, request.kieRecovery,
        startBudget);
      // A repeat of a request that already has a receipt reaches here without having called createTask.
      startBudget();
    }
  } catch (error) {
    const stored = await client.receipt(id);
    if (stored) checkpoint(stored, request);
    throw error;
  }
  checkpoint(receipt, request);
  while (receipt.status === 'accepted') {
    signal.throwIfAborted();
    receipt = await queryTask(client, id, signal);
    checkpoint(receipt, request);
    if (receipt.status === 'accepted') await delay(ctx.kiePollDelayMs ?? 2000, undefined, { signal });
  }
  if (receipt.status !== 'success') throw new KieError('KIE_TASK_FAILED', receipt.taskId);
  const bytes = await client.download(id, 0, signal);
  return { b64: Buffer.from(bytes).toString('base64'), usage: null, webSearchCalls: 0,
    effectiveModel: request.options.model };
}
