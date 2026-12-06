import Database from 'better-sqlite3';
import { backupCloudDb, listCloudBackups, restoreCloudDb } from '../backup.js';
import { verifyCloudBackup } from '../backupVerify.js';
import { dbPathOf, isMain, OpsUsageError, parseFlags, positiveInt, processIo, reportFailure, requireFlag, type OpsIo } from './common.js';

/**
 * 운영자 DB 백업·검증·목록·복원 CLI.
 *   backup --db <path> --dir <dir> [--retain <n>]
 *   verify --file <path>
 *   list --dir <dir>
 *   restore --file <path> --db <path> [--pre-backup-dir <dir>]
 */
function dirOf(flags: ReadonlyMap<string, string>, env: NodeJS.ProcessEnv): string {
  const dir = flags.get('dir') ?? env.IMGGEN2_CLOUD_BACKUP_DIR;
  if (!dir?.trim()) throw new OpsUsageError('--dir 또는 IMGGEN2_CLOUD_BACKUP_DIR 이(가) 필요하다');
  return dir;
}

async function runBackupCommand(flags: ReadonlyMap<string, string>, env: NodeJS.ProcessEnv, now: () => Date) {
  const dbPath = dbPathOf(flags, env);
  const dir = dirOf(flags, env);
  const rawRetain = flags.get('retain');
  const retainCount = rawRetain === undefined ? undefined : positiveInt(rawRetain, 'retain');
  const db = new Database(dbPath, { fileMustExist: true });
  try {
    return await backupCloudDb(db, dir, { ...(retainCount !== undefined ? { retainCount } : {}), now });
  } finally {
    db.close();
  }
}

async function runRestoreCommand(flags: ReadonlyMap<string, string>, env: NodeJS.ProcessEnv, now: () => Date) {
  const filePath = requireFlag(flags, 'file');
  const dbPath = dbPathOf(flags, env);
  const preBackupDir = flags.has('pre-backup-dir') ? requireFlag(flags, 'pre-backup-dir') : undefined;
  return restoreCloudDb(filePath, dbPath, { ...(preBackupDir !== undefined ? { preBackupDir } : {}), now });
}

export async function runBackup(
  argv: readonly string[],
  io: OpsIo,
  env: NodeJS.ProcessEnv = process.env,
  now: () => Date = () => new Date(),
): Promise<void> {
  const [command, ...rest] = argv;
  const flags = parseFlags(rest);
  let result: unknown;
  switch (command) {
    case 'backup':
      result = await runBackupCommand(flags, env, now);
      break;
    case 'verify':
      result = verifyCloudBackup(requireFlag(flags, 'file'));
      break;
    case 'list':
      result = listCloudBackups(dirOf(flags, env));
      break;
    case 'restore':
      result = await runRestoreCommand(flags, env, now);
      break;
    default:
      throw new OpsUsageError('사용법: backup | verify | list | restore');
  }
  io.out(JSON.stringify(result, null, 2));
}

if (isMain(import.meta.url)) {
  void runBackup(process.argv.slice(2), processIo).catch(error => {
    process.exitCode = reportFailure(error, processIo);
  });
}
