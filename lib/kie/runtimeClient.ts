import type { RuntimeContext } from '../runtimeContext.js';
import { downloadGrokImageUrl } from '../grokImageDownload.js';
import { KieError, createKieClient } from './client.js';
import { createDbKieTaskStore } from './dbTaskStore.js';

/** The KIE client of a running server: its key, its transport and download (fixtures replace both on the context), and the app's receipt store. */
export function createRuntimeKieClient(ctx: RuntimeContext): ReturnType<typeof createKieClient> {
  if (!ctx.kieApiKey?.trim()) throw new KieError('KIE_NOT_CONFIGURED');
  return createKieClient({ apiKey: ctx.kieApiKey, fetch: ctx.kieFetch ?? globalThis.fetch, store: createDbKieTaskStore(),
    downloadImage: ctx.kieDownloadImage ?? (async (url, signal) => (await downloadGrokImageUrl(url, signal)).buffer) });
}
