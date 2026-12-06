import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import Database from 'better-sqlite3';
import { CloudBackupError, verifyCloudBackup, type CloudBackupSummary } from './backupVerify.js';

export const BACKUP_FILE_PATTERN = /^cloud-(\d{8}T\d{9}Z)-[0-9a-f]+\.sqlite$/;
export const DEFAULT_BACKUP_RETAIN_COUNT = 24;

export interface BackupOptions {
  readonly retainCount?: number;
  readonly now?: () => Date;
}

export interface BackupResult {
  readonly filePath: string;
  readonly summary: CloudBackupSummary;
  readonly pruned: string[];
}

export interface BackupEntry {
  readonly filename: string;
  readonly filePath: string;
  readonly size: number;
  readonly createdAt: string;
}

export interface RestoreOptions {
  readonly preBackupDir?: string;
  readonly now?: () => Date;
}

export interface RestoreResult {
  readonly restoredPath: string;
  readonly summary: CloudBackupSummary;
}

export interface BackupSchedulerOptions {
  readonly db: Database.Database;
  readonly destDir: string;
  readonly retainCount?: number;
  readonly now?: () => Date;
  readonly onBackup?: (result: BackupResult) => void;
  readonly onError?: (error: unknown) => void;
}

export interface BackupScheduler {
  run(): Promise<BackupResult | undefined>;
  drain(): Promise<void>;
}

function formatBackupStamp(date: Date): string {
  return date.toISOString().replace(/[-:.]/g, '');
}

function isoFromStamp(stamp: string): string {
  return `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T`
    + `${stamp.slice(9, 11)}:${stamp.slice(11, 13)}:${stamp.slice(13, 15)}.${stamp.slice(15, 18)}Z`;
}

function removeSqliteSidecars(dbPath: string): void {
  rmSync(`${dbPath}-wal`, { force: true });
  rmSync(`${dbPath}-shm`, { force: true });
  rmSync(`${dbPath}-journal`, { force: true });
}

function readBackupEntries(destDir: string) {
  if (!existsSync(destDir)) return [];
  if (!statSync(destDir).isDirectory()) throw new CloudBackupError('CLOUD_BACKUP_NOT_A_DIR', destDir);
  const items: Array<BackupEntry & { readonly stamp: string; readonly mtimeNs: bigint }> = [];
  for (const filename of readdirSync(destDir)) {
    const match = BACKUP_FILE_PATTERN.exec(filename);
    const stamp = match?.[1];
    if (!stamp) continue;
    const filePath = join(destDir, filename);
    const stat = lstatSync(filePath, { bigint: true });
    if (!stat.isFile()) continue;
    items.push({ filename, filePath, size: Number(stat.size), createdAt: isoFromStamp(stamp), stamp, mtimeNs: stat.mtimeNs });
  }
  return items.sort((a, b) => b.stamp.localeCompare(a.stamp)
    || (b.mtimeNs > a.mtimeNs ? 1 : b.mtimeNs < a.mtimeNs ? -1 : 0)
    || b.filename.localeCompare(a.filename));
}

export function listCloudBackups(destDir: string): BackupEntry[] {
  return readBackupEntries(destDir).map(({ filename, filePath, size, createdAt }) => ({ filename, filePath, size, createdAt }));
}

function pruneOldBackups(destDir: string, retainCount: number, keepPath: string): string[] {
  const others = readBackupEntries(destDir).filter(entry => entry.filePath !== keepPath);
  const pruned: string[] = [];
  for (const stale of others.slice(retainCount - 1)) {
    rmSync(stale.filePath, { force: true });
    pruned.push(stale.filePath);
  }
  return pruned;
}

export async function backupCloudDb(
  db: Database.Database,
  destDir: string,
  options: BackupOptions = {},
): Promise<BackupResult> {
  const retainCount = options.retainCount ?? DEFAULT_BACKUP_RETAIN_COUNT;
  if (!Number.isSafeInteger(retainCount) || retainCount < 1) {
    throw new CloudBackupError('CLOUD_BACKUP_INVALID_RETAIN', 'retainCount must be a positive integer');
  }
  const stamp = formatBackupStamp((options.now ?? (() => new Date()))());
  const rand = randomBytes(4).toString('hex');
  mkdirSync(destDir, { recursive: true });
  const tempPath = join(destDir, `cloud-${stamp}-${process.pid}-${rand}.sqlite.tmp`);
  const finalPath = join(destDir, `cloud-${stamp}-${rand}.sqlite`);
  try {
    await db.backup(tempPath);
    const verified = verifyCloudBackup(tempPath);
    removeSqliteSidecars(tempPath);
    renameSync(tempPath, finalPath);
    const pruned = pruneOldBackups(destDir, retainCount, finalPath);
    return { filePath: finalPath, summary: { ...verified, path: finalPath }, pruned };
  } catch (error) {
    rmSync(tempPath, { force: true });
    removeSqliteSidecars(tempPath);
    throw error;
  }
}

function corruptDatabase(error: unknown): boolean {
  return error instanceof Error && 'code' in error && (error.code === 'SQLITE_NOTADB' || error.code === 'SQLITE_CORRUPT');
}

function preserveDamagedFiles(target: string, dir: string, now: () => Date) {
  mkdirSync(dir, { recursive: true });
  const name = join(dir, 'pre-restore-' + formatBackupStamp(now()) + '-' + randomBytes(4).toString('hex') + '.sqlite.corrupt');
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    if (existsSync(target + suffix)) copyFileSync(target + suffix, name + suffix);
  }
}

export async function restoreCloudDb(
  backupPath: string,
  targetDbPath: string,
  options: RestoreOptions = {},
): Promise<RestoreResult> {
  if (targetDbPath === ':memory:') {
    throw new CloudBackupError('CLOUD_BACKUP_INVALID_TARGET', 'cannot restore to :memory:');
  }
  const summary = verifyCloudBackup(backupPath);
  const targetDir = dirname(targetDbPath);
  mkdirSync(targetDir, { recursive: true });
  const stagedPath = join(targetDir, basename(targetDbPath) + '.restore-' + randomBytes(8).toString('hex') + '.tmp');
  try {
    copyFileSync(backupPath, stagedPath);
    if (verifyCloudBackup(stagedPath).sha256 !== summary.sha256) throw new CloudBackupError('CLOUD_BACKUP_CHANGED');
    if (existsSync(targetDbPath)) {
      const target = new Database(targetDbPath, { fileMustExist: true });
      let damaged = false;
      try {
        target.prepare('SELECT name FROM sqlite_master LIMIT 1').get();
        if (options.preBackupDir) await backupCloudDb(target, options.preBackupDir, options.now ? { now: options.now } : {});
      } catch (error) {
        if (!corruptDatabase(error)) throw error;
        damaged = true;
      } finally { target.close(); }
      if (!damaged) {
        const source = new Database(stagedPath, { fileMustExist: true, readonly: true });
        try { await source.backup(targetDbPath); } finally { source.close(); }
        // 활성 WAL 연결이 있어도 복원 대상에서 새 스냅샷을 읽어 원장과 이미지를 검증한다.
        const restored = new Database(targetDbPath, { fileMustExist: true });
        try { await restored.backup(stagedPath); } finally { restored.close(); }
        const checked = verifyCloudBackup(stagedPath);
        return { restoredPath: targetDbPath, summary: { ...checked, path: targetDbPath } };
      }
      preserveDamagedFiles(targetDbPath, options.preBackupDir ?? targetDir, options.now ?? (() => new Date()));
    }
    renameSync(stagedPath, targetDbPath);
    removeSqliteSidecars(targetDbPath);
    return { restoredPath: targetDbPath, summary: verifyCloudBackup(targetDbPath) };
  } finally {
    rmSync(stagedPath, { force: true });
    removeSqliteSidecars(stagedPath);
  }
}

function defaultBackupErrorLog(error: unknown): void {
  const code = (error as { code?: unknown } | null)?.code;
  console.error(JSON.stringify({ code: typeof code === 'string' ? code : 'CLOUD_BACKUP_FAILED', path: '/backup' }));
}

export function createBackupScheduler(options: BackupSchedulerOptions): BackupScheduler {
  let pending: Promise<BackupResult | undefined> | undefined;
  const onError = options.onError ?? defaultBackupErrorLog;
  async function execute(): Promise<BackupResult | undefined> {
    try {
      const backupOptions: BackupOptions = {
        ...(options.retainCount !== undefined ? { retainCount: options.retainCount } : {}),
        ...(options.now !== undefined ? { now: options.now } : {}),
      };
      const result = await backupCloudDb(options.db, options.destDir, backupOptions);
      options.onBackup?.(result);
      return result;
    } catch (error) {
      onError(error);
      return undefined;
    }
  }
  return {
    run(): Promise<BackupResult | undefined> {
      if (pending) return pending;
      pending = execute().finally(() => { pending = undefined; });
      return pending;
    },
    async drain(): Promise<void> {
      await pending;
    },
  };
}
