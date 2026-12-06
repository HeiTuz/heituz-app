import type { RuntimeContext } from '../../runtimeContext.js';
import { getProvider } from '../registry.js';
import { KieError, createKieClient } from '../../kie/client.js';
import { createRuntimeKieClient } from '../../kie/runtimeClient.js';
import { executeKieImage } from '../../kie/execution.js';
import type { ExecutionResultFor, ImageExecutionRequest, PreparedImageExecution } from '../execution/types.js';
import type { ProviderAdapterV1 } from './types.js';

type Client = ReturnType<typeof createKieClient>;
export interface KiePreparedAdapter extends ProviderAdapterV1 {
  submit: Client['submit']; query: Client['query']; download: Client['download'];
}
export function createKieAdapter(ctx: RuntimeContext, injected?: Client): KiePreparedAdapter {
  const requireClient = () => injected ?? createRuntimeKieClient(ctx);
  return {
    laneId: 'kie',
    async prepareImageExecution<R extends ImageExecutionRequest>(runtime: RuntimeContext, request: R): Promise<PreparedImageExecution<R['surface']>> {
      const client = requireClient();
      if (!['classic', 'node'].includes(request.surface)) throw new KieError('KIE_SURFACE_UNSUPPORTED');
      return { execute: async () => ({ kind: 'single', value: await executeKieImage(runtime, client, request) }) as ExecutionResultFor<R['surface']> };
    },
    validateAuth: () => injected || ctx.kieApiKey?.trim() ? { ok: true } : { ok: false, reason: 'KIE server API key missing' },
    listModels: () => getProvider('kie').models,
    normalizeError(error) {
      const code = error instanceof KieError ? error.code : 'KIE_UNKNOWN';
      const status = (error as { status?: unknown } | null)?.status;
      return { code, message: code, ...(typeof status === 'number' ? { status } : {}), retryable: !code.startsWith('KIE_SUBMISSION_') && (['KIE_HTTP_ERROR', 'KIE_DOWNLOAD_FAILED'].includes(code)
        || (typeof status === 'number' && [408,429,500,502,503,504].includes(status))) };
    },
    submit: (...args) => requireClient().submit(...args),
    query: (...args) => requireClient().query(...args),
    download: (...args) => requireClient().download(...args),
  };
}
