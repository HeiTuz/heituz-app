import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import { getDb } from '../db.js';
import type { KieReceipt, KieTaskStore } from './taskStore.js';
// Reuse the application's SQLite ledger. Receipts outlive transient job TTLs:
// an uncertain POST must remain blocked even after restart/job-cache eviction.
export function createDbKieTaskStore(database?: Database.Database): KieTaskStore {
  const db = () => database ?? getDb();
  const key = (id: string) => 'provider.kie.' + createHash('sha256').update(id).digest('hex');
  return {
    async read(id) {
      const row = db().prepare('SELECT value FROM _meta WHERE key = ?').get(key(id)) as { value: string } | undefined;
      return row ? JSON.parse(row.value) as KieReceipt : null;
    },
    async reserve(receipt) {
      return db().prepare('INSERT OR IGNORE INTO _meta(key, value) VALUES (?, ?)')
        .run(key(receipt.requestId), JSON.stringify(receipt)).changes === 1;
    },
    async write(receipt) {
      db().prepare(`INSERT INTO _meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE
        SET value=json_patch(excluded.value, CASE WHEN json_extract(_meta.value, '$.canceled') = 1
          THEN '{"canceled":true}' ELSE '{}' END)`)
        .run(key(receipt.requestId), JSON.stringify(receipt));
    },
  };
}
