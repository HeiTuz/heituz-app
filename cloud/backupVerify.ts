import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { copyFileSync, mkdtempSync, closeSync, existsSync, openSync, readSync, rmSync, statSync } from 'node:fs';
import Database from 'better-sqlite3';
import { z } from 'zod';
import { jobSchema } from './jobStore.js';
import { storedQuoteSchema } from './quotes.js';
import { accountTombstoneSchema } from './tombstone.js';
import { enrollmentAllowanceRecordSchema, enrollmentSheetBytesRecordSchema } from './enrollmentStore.js';
import { enrollmentSheetMetadataSchema } from '../shared/cloud/enrollment.js';
import { CloudError } from './errors.js';
import { bucketSchema, entrySchema, holdSchema } from './walletSchema.js';

export class CloudBackupError extends CloudError {
  constructor(code: string, detail?: string) {
    super(code, 500);
    this.name = 'CloudBackupError';
    if (detail) this.message = `${code}: ${detail}`;
  }
}

export interface CloudBackupSummary {
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly totalRecords: number;
  readonly scopes: Record<string, number>;
  readonly accounts: number;
}

type LedgerKind = z.infer<typeof entrySchema>['kind'];

interface AccountTotals {
  granted: number;
  available: number;
  held: number;
  spent: number;
  expired: number;
  ledger: Record<LedgerKind, number>;
}

const rawRecordSchema = z.object({ scope: z.string(), id: z.string(), value: z.string() });
const masterRowSchema = z.object({ type: z.string(), name: z.string(), tbl_name: z.string() });
const columnRowSchema = z.object({ name: z.string() });

function emptyAccountTotals(): AccountTotals {
  return {
    granted: 0,
    available: 0,
    held: 0,
    spent: 0,
    expired: 0,
    ledger: { grant: 0, reserve: 0, commit: 0, release: 0, expire: 0, refund: 0 },
  };
}

function sha256File(filePath: string): string {
  const hash = createHash('sha256');
  const fd = openSync(filePath, 'r');
  const buffer = Buffer.allocUnsafe(65536);
  try {
    while (true) {
      const read = readSync(fd, buffer, 0, buffer.length, null);
      if (read === 0) break;
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest('hex');
}

function parseJson(raw: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return { ok: false };
  }
}

function assertBackupSchema(db: Database.Database): void {
  const integrity = z.array(z.object({ integrity_check: z.literal('ok') })).length(1).safeParse(db.pragma('integrity_check'));
  if (!integrity.success) {
    throw new CloudBackupError('CLOUD_BACKUP_INTEGRITY_FAILED', 'PRAGMA integrity_check did not return ok');
  }
  const objects = db.prepare(
    "SELECT type, name, tbl_name FROM sqlite_master WHERE (type = 'table' AND name = 'cloud_records') OR (type = 'index' AND tbl_name = 'cloud_records')",
  ).all().map(row => masterRowSchema.parse(row));
  const hasTable = objects.some(row => row.type === 'table' && row.name === 'cloud_records');
  const hasAccountIdx = objects.some(row => row.type === 'index' && row.name === 'cloud_records_accountId');
  const hasStateIdx = objects.some(row => row.type === 'index' && row.name === 'cloud_records_state');
  if (!hasTable || !hasAccountIdx || !hasStateIdx) {
    throw new CloudBackupError('CLOUD_BACKUP_SCHEMA_INVALID', 'missing cloud_records table or required indexes');
  }
  const columns = db.pragma('table_info(cloud_records)');
  const columnNames = Array.isArray(columns) ? columns.map(col => columnRowSchema.parse(col).name) : [];
  if (!['scope', 'id', 'value'].every(name => columnNames.includes(name))) {
    throw new CloudBackupError('CLOUD_BACKUP_SCHEMA_INVALID', 'cloud_records columns mismatch');
  }
}

function assertAccountInvariants(accountId: string, acc: AccountTotals): void {
  const { granted, available, held, spent, expired, ledger } = acc;
  if (available < 0 || held < 0 || spent < 0 || expired < 0 || granted < 0) {
    throw new CloudBackupError('CLOUD_BACKUP_WALLET_INVARIANT', `negative totals for account ${accountId}`);
  }
  if (granted !== available + held + spent + expired) {
    throw new CloudBackupError('CLOUD_BACKUP_WALLET_INVARIANT', `balance equation mismatch for account ${accountId}`);
  }
  if (
    granted !== ledger.grant
    || spent !== ledger.commit - ledger.refund
    || held !== ledger.reserve - ledger.commit - ledger.release
    || expired !== ledger.expire
  ) {
    throw new CloudBackupError('CLOUD_BACKUP_WALLET_INVARIANT', `ledger totals mismatch for account ${accountId}`);
  }
}

function accumulateWalletRecord(scope: string, id: string, parsed: unknown, accounts: Map<string, AccountTotals>): void {
  if (scope === 'bucket') {
    const bucket = bucketSchema.safeParse(parsed);
    if (!bucket.success) throw new CloudBackupError('CLOUD_BACKUP_CORRUPT_RECORD', `invalid bucket ${id}`);
    const b = bucket.data;
    if (b.amount !== b.remaining + b.held + b.spent + b.expired) {
      throw new CloudBackupError('CLOUD_BACKUP_WALLET_INVARIANT', `bucket conservation failed for ${id}`);
    }
    const acc = accounts.get(b.accountId) ?? emptyAccountTotals();
    acc.granted += b.amount;
    acc.available += b.remaining;
    acc.held += b.held;
    acc.spent += b.spent;
    acc.expired += b.expired;
    accounts.set(b.accountId, acc);
    return;
  }
  if (scope === 'wallet-entry') {
    const entry = entrySchema.safeParse(parsed);
    if (!entry.success) throw new CloudBackupError('CLOUD_BACKUP_CORRUPT_RECORD', `invalid wallet-entry ${id}`);
    const e = entry.data;
    const acc = accounts.get(e.accountId) ?? emptyAccountTotals();
    acc.ledger[e.kind] += e.amount;
    accounts.set(e.accountId, acc);
  }
}

function checkWalletLinks(db: Database.Database): void {
  const lookup = db.prepare('SELECT value FROM cloud_records WHERE scope=? AND id=?');
  const rows = db.prepare('SELECT id, value FROM cloud_records WHERE scope=?');
  const held = new Map<string, number>();
  for (const row of rows.iterate('hold') as Iterable<{id: string; value: string}>) {
    const parsed = holdSchema.safeParse(JSON.parse(row.value));
    if (!parsed.success) throw new CloudBackupError('CLOUD_BACKUP_CORRUPT_RECORD', 'hold');
    const h = parsed.data;
    if (row.id !== JSON.stringify([h.accountId, h.requestId]) || h.allocations.reduce((n, a) => n + a.amount, 0) !== h.amount) {
      throw new CloudBackupError('CLOUD_BACKUP_WALLET_INVARIANT', 'hold amount');
    }
    for (const a of h.allocations) {
      const b = lookup.get('bucket', a.grantId) as {value: string} | undefined;
      if (!b || JSON.parse(b.value).accountId !== h.accountId || a.charged > a.amount) throw new CloudBackupError('CLOUD_BACKUP_WALLET_INVARIANT', 'hold allocation');
      if (h.state === 'held') held.set(a.grantId, (held.get(a.grantId) ?? 0) + a.amount);
    }
  }
  for (const row of rows.iterate('grant-key') as Iterable<{id: string; value: string}>) {
    const grantId: unknown = JSON.parse(row.value);
    const b = typeof grantId === 'string' && lookup.get('bucket', grantId) as {value: string} | undefined;
    if (!b) throw new CloudBackupError('CLOUD_BACKUP_WALLET_INVARIANT', 'grant-key');
    const bucket = bucketSchema.parse(JSON.parse(b.value));
    if (row.id !== JSON.stringify([bucket.accountId, bucket.idempotencyKey])) throw new CloudBackupError('CLOUD_BACKUP_WALLET_INVARIANT', 'grant-key owner');
  }
  for (const row of rows.iterate('bucket') as Iterable<{id: string; value: string}>) {
    const b = bucketSchema.parse(JSON.parse(row.value));
    const key = lookup.get('grant-key', JSON.stringify([b.accountId, b.idempotencyKey])) as {value: string} | undefined;
    if (!key || JSON.parse(key.value) !== row.id) throw new CloudBackupError('CLOUD_BACKUP_WALLET_INVARIANT', 'missing grant-key');
    if (b.held !== (held.get(row.id) ?? 0)) throw new CloudBackupError('CLOUD_BACKUP_WALLET_INVARIANT', 'missing hold');
  }
}

const recordSchemas: Record<string, z.ZodType> = {
  job: jobSchema, quote: storedQuoteSchema, identity: z.string().min(1),
  'device-session': z.object({ accountId: z.string(), expiresAt: z.number() }),
  'enrollment-allowance': enrollmentAllowanceRecordSchema, 'enrollment-sheet': enrollmentSheetMetadataSchema,
  'enrollment-sheet-bytes': enrollmentSheetBytesRecordSchema, 'account-tombstone': accountTombstoneSchema,
};

function checkStoredRecord(scope: string, id: string, value: unknown) {
  const schema = Object.hasOwn(recordSchemas, scope) ? recordSchemas[scope] : undefined;
  if (schema && !schema.safeParse(value).success) throw new CloudBackupError('CLOUD_BACKUP_CORRUPT_RECORD', scope + '/' + id);
  if (scope !== 'result' && scope !== 'result-candidate' && scope !== 'enrollment-sheet-bytes') return;
  const row = z.object({ b64: z.string(), size: z.number().optional(), hash: z.string().optional(), resultHash: z.string().optional() }).safeParse(value);
  if (!row.success) throw new CloudBackupError('CLOUD_BACKUP_CORRUPT_RECORD', scope + '/' + id);
  const bytes = Buffer.from(row.data.b64, 'base64');
  if (createHash('sha256').update(bytes).digest('hex') !== (row.data.hash ?? row.data.resultHash)
    || (row.data.size !== undefined && bytes.length !== row.data.size)) throw new CloudBackupError('CLOUD_BACKUP_CORRUPT_RECORD', scope + '/' + id);
}

function inspectBackupRecords(db: Database.Database) {
  const scopes: Record<string, number> = {};
  const accounts = new Map<string, AccountTotals>();
  let totalRecords = 0;
  for (const rawRow of db.prepare('SELECT scope, id, value FROM cloud_records ORDER BY scope, id').iterate()) {
    const row = rawRecordSchema.parse(rawRow);
    const parsed = parseJson(row.value);
    if (!parsed.ok) throw new CloudBackupError('CLOUD_BACKUP_CORRUPT_RECORD', `invalid JSON at ${row.scope}/${row.id}`);
    totalRecords += 1;
    scopes[row.scope] = (scopes[row.scope] ?? 0) + 1;
    checkStoredRecord(row.scope, row.id, parsed.value);
    accumulateWalletRecord(row.scope, row.id, parsed.value, accounts);
  }
  checkWalletLinks(db);
  for (const [accountId, totals] of accounts) assertAccountInvariants(accountId, totals);
  return { totalRecords, scopes, accounts: accounts.size };
}

export function verifyCloudBackup(backupPath: string): CloudBackupSummary {
  const stat = statSync(backupPath);
  if (!stat.isFile()) throw new CloudBackupError('CLOUD_BACKUP_NOT_A_FILE', backupPath);
  if (existsSync(backupPath + '-wal') && statSync(backupPath + '-wal').size > 0) {
    throw new CloudBackupError('CLOUD_BACKUP_UNCHECKPOINTED', backupPath);
  }
  const dir = mkdtempSync(join(tmpdir(), 'heituz-verify-'));
  try {
    const path = join(dir, 'snapshot.sqlite');
    copyFileSync(backupPath, path);
    const db = new Database(path, { fileMustExist: true, readonly: true });
    try {
      assertBackupSchema(db);
      const totals = inspectBackupRecords(db);
      for (const field of ['accountId', 'state']) {
        const row = db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name=?")
          .get('cloud_records_' + field) as {sql: string};
        if (!row.sql.replace(/\s+/g, '').endsWith(`(scope,json_extract(value,'$.${field}'))`)) {
          throw new CloudBackupError('CLOUD_BACKUP_SCHEMA_INVALID', field);
        }
      }
      return { path: backupPath, bytes: stat.size, sha256: sha256File(path), ...totals };
    } finally { db.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
