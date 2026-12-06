import type { RuntimeContext } from '../../runtimeContext.js';
import { getProvider } from '../registry.js';
import { executeFalImage } from '../../fal/execution.js';
import { createDbFalReceiptStore } from '../../fal/receipt.js';
import { falConfigured, falSettingsOf, falTimeoutOf, resolveFalPort } from '../../fal/runtime.js';
import { FalError, FalHttpError, type FalExecutionExtras } from '../../fal/types.js';
import type { ExecutionResultFor, ImageExecutionRequest, PreparedImageExecution } from '../execution/types.js';
import type { ProviderAdapterV1, ProviderError } from './types.js';

/** Codes whose cause is the connection or the queue's mood; asking again later can succeed without a new submission. */
const RETRYABLE_CODES: ReadonlySet<string> = new Set([
  'FAL_DOWNLOAD_FAILED', 'FAL_LOOKUP_UNAVAILABLE', 'FAL_TASK_NOT_FOUND', 'FAL_LOCAL_WAIT_TIMEOUT', 'FAL_RATE_LIMITED', 'FAL_LOOKUP_URL_UNAVAILABLE',
]);

function statusOf(error: unknown): number | undefined {
  if (error instanceof FalHttpError) return error.httpStatus;
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === 'number' ? status : undefined;
}

function normalize(error: unknown): ProviderError {
  if (error instanceof FalError) return { code: error.code, message: error.message, retryable: RETRYABLE_CODES.has(error.code) };
  const status = statusOf(error);
  const code = status === 401 || status === 403 ? 'FAL_AUTH_REJECTED' : status === 429 ? 'FAL_RATE_LIMITED' : status !== undefined ? 'FAL_HTTP_ERROR' : 'FAL_UNKNOWN';
  const message = error instanceof Error ? error.message : String(error);
  return { code, message, ...(status !== undefined ? { status } : {}),
    retryable: status !== undefined && [408, 429, 500, 502, 503, 504].includes(status) };
}

export function createFalAdapter(ctx: RuntimeContext): ProviderAdapterV1 {
  return {
    laneId: 'fal',
    async prepareImageExecution<R extends ImageExecutionRequest>(runtime: RuntimeContext, request: R): Promise<PreparedImageExecution<R['surface']>> {
      if (request.surface !== 'node') throw new FalError('FAL_SURFACE_UNSUPPORTED', 'fal runs node steps only', { outcome: 'failed' });
      const fal: FalExecutionExtras | undefined = request.fal;
      if (!fal) throw new FalError('FAL_EXECUTION_CONTEXT_MISSING', 'A fal request needs its attempt context', { outcome: 'failed' });
      const deps = { port: resolveFalPort(runtime), receipts: createDbFalReceiptStore(), settings: falSettingsOf(runtime), timeoutMs: falTimeoutOf(runtime), checkpoint: runtime.falCheckpoint };
      return { execute: async () => ({ kind: 'single', value: await executeFalImage(deps, { ...request, fal }) }) as ExecutionResultFor<R['surface']> };
    },
    validateAuth: () => falConfigured(ctx) ? { ok: true } : { ok: false, reason: 'fal API key missing' },
    listModels: () => getProvider('fal').models,
    normalizeError: normalize,
  };
}
