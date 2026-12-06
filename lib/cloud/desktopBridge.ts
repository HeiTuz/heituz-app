import { randomUUID } from 'node:crypto';
import { cloudBridgeResponseSchema } from '../../shared/cloud/session.js';
import { CloudClientError } from './client.js';
import type { CloudSessionStore } from './session.js';
import { config } from '../../config.js';

/** 자식 서버 전용 IPC. 렌더러와 HTTP에는 토큰이나 저장소 메서드를 노출하지 않는다. */
export function desktopCloudBridge(origin: string): { store: CloudSessionStore; openBrowser: (url: string) => Promise<void> } {
  const request = (operation: 'read' | 'write' | 'delete' | 'open', value?: string): Promise<string | null> => {
    if (!process.send || !process.connected) return Promise.reject(new CloudClientError('CLOUD_SECURE_STORE_UNAVAILABLE', 503));
    return new Promise((resolve, reject) => {
      const id = randomUUID();
      const finish = (code?: string, result: string | null = null) => {
        clearTimeout(timer);
        process.off('message', receive);
        process.off('disconnect', disconnected);
        if (code) reject(new CloudClientError(code, 503)); else resolve(result);
      };
      const receive = (message: unknown) => {
        const parsed = cloudBridgeResponseSchema.safeParse(message);
        if (parsed.success && parsed.data.id === id) finish(parsed.data.code, parsed.data.value ?? null);
      };
      const disconnected = () => finish('CLOUD_DESKTOP_DISCONNECTED');
      const timer = setTimeout(() => finish('CLOUD_DESKTOP_TIMEOUT'), config.cloud.bridgeTimeoutMs);
      process.on('message', receive);
      process.once('disconnect', disconnected);
      process.send?.({ channel: 'imggen2.cloud', id, operation, origin, ...(value === undefined ? {} : { value }) },
        error => { if (error) finish('CLOUD_DESKTOP_DISCONNECTED'); });
    });
  };
  return {
    store: { read: () => request('read'), write: async value => { await request('write', value); },
      delete: async () => { await request('delete'); } },
    openBrowser: async url => { await request('open', url); },
  };
}
