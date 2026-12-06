import { mkdir, readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
export interface KieReceipt {
  requestId: string; fingerprint: string;
  status: 'submitting' | 'unknown' | 'accepted' | 'success' | 'failed';
  taskId?: string; resultUrls?: string[];
  ownerPid?: number;
  /** When the owning process started (ms), so a recycled pid is not mistaken for it. Absent on receipts from before it was recorded. */
  ownerStartedAt?: number;
  recovery?: KieRecovery;
  savedFilename?: string;
  canceled?: boolean;
}
export interface KieRecovery {
  /** `'layers'` is only read, to recognise a receipt written before the layer decomposition moved to fal (lib/kie/recovery.ts); nothing writes one any more. */
  surface?: 'classic' | 'node' | 'layers';
  body: Record<string, unknown>;
  actualPrompt: string;
  idempotencyKey?: string | null;
}
export interface KieTaskStore {
  read(requestId: string): Promise<KieReceipt | null>;
  reserve(receipt: KieReceipt): Promise<boolean>;
  write(receipt: KieReceipt): Promise<void>;
}
// The owner supplies a server-only data directory. No token or prompt is stored.
export function createFileKieTaskStore(directory: string): KieTaskStore {
  const path = (id: string) => join(directory, `${createHash('sha256').update(id).digest('hex')}.json`);
  return {
    async read(id) {
      try { return JSON.parse(await readFile(path(id), 'utf8')) as KieReceipt; }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
    },
    async reserve(receipt) {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      try { await writeFile(path(receipt.requestId), JSON.stringify(receipt), { flag: 'wx', mode: 0o600 }); return true; }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false; throw error; }
    },
    async write(receipt) {
      const temporary = `${path(receipt.requestId)}.${randomUUID()}.tmp`;
      try { await writeFile(temporary, JSON.stringify(receipt), { flag: 'wx', mode: 0o600 }); await rename(temporary, path(receipt.requestId)); }
      finally { await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
    },
  };
}
