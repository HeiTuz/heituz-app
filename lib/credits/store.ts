import type Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import type { CreditJob, LedgerEntry, StoredQuote, Wallet } from './types.js';
const prefix = 'credit.mock.';
function key(kind: string, ...ids: string[]) {
  return prefix + kind + '.' + createHash('sha256').update(JSON.stringify(ids)).digest('hex');
}
// Explicit DB injection only. Never opens the user's application database.
export function createCreditStore(db: Database.Database) {
  function read<T>(kind: string, ...ids: string[]): T | undefined {
    const row = db.prepare('SELECT value FROM _meta WHERE key=?').get(key(kind, ...ids)) as { value: string } | undefined;
    return row ? JSON.parse(row.value) as T : undefined;
  }
  function put(kind: string, value: unknown, ...ids: string[]) {
    db.prepare('INSERT INTO _meta(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
      .run(key(kind, ...ids), JSON.stringify(value));
  }
  return {
    transaction<T>(run: () => T): T { return db.transaction(run).immediate(); },
    wallet: (id: string) => read<Wallet>('wallet', id),
    putWallet: (id: string, wallet: Wallet) => put('wallet', wallet, id),
    quote: (id: string) => read<StoredQuote>('quote', id),
    putQuote: (quote: StoredQuote) => put('quote', quote, quote.quoteId),
    jobs: (accountId: string): CreditJob[] => (db.prepare("SELECT value FROM _meta WHERE key LIKE 'credit.mock.job.%' ORDER BY rowid DESC").all() as { value: string }[])
      .map(row => JSON.parse(row.value) as CreditJob).filter(job => job.accountId === accountId),
    job: (id: string) => read<CreditJob>('job', id),
    putJob: (job: CreditJob) => put('job', job, job.requestId),
    request: (account: string, idempotency: string) => read<string>('request', account, idempotency),
    bindRequest: (job: CreditJob) => put('request', job.requestId, job.accountId, job.idempotencyKey),
    append(entry: LedgerEntry) {
      db.prepare('INSERT INTO _meta(key,value) VALUES (?,?)')
        .run(key('ledger', entry.requestId, entry.kind), JSON.stringify(entry));
    },
    ledger(requestId: string): LedgerEntry[] {
      return ['reserve','commit','release'].map(kind => read<LedgerEntry>('ledger', requestId, kind))
        .filter((entry): entry is LedgerEntry => !!entry);
    },
  };
}
export type CreditStore = ReturnType<typeof createCreditStore>;
