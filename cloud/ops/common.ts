import { pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';
import { z } from 'zod';
import { createCloudStore } from '../store.js';
import { createWallet } from '../wallet.js';

/** 운영 CLI 공통: 인자 해석, DB 열기, 출력 포트. 네트워크와 외부 서비스는 쓰지 않는다. */
export interface OpsIo { out(line: string): void; err(line: string): void }
export class OpsUsageError extends Error {}

const DEFAULT_COMPENSATION_TTL_MS = 30 * 86400_000;

export function parseFlags(argv: readonly string[]) {
  const flags = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 2) {
    const name = argv[i];
    const value = argv[i + 1];
    if (!name?.startsWith('--') || value === undefined) throw new OpsUsageError(`잘못된 인자: ${name ?? ''}`);
    flags.set(name.slice(2), value);
  }
  return flags;
}

export function requireFlag(flags: ReadonlyMap<string, string>, name: string) {
  const value = flags.get(name)?.trim();
  if (!value) throw new OpsUsageError(`--${name} 이(가) 필요하다`);
  return value;
}

export function positiveInt(raw: string, name: string) {
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) throw new OpsUsageError(`--${name} 은(는) 양의 정수여야 한다`);
  return value;
}

/** 기존 cloud DB만 연다. 없는 경로를 새로 만들지 않는다. */
export function openOps(dbPath: string, env: NodeJS.ProcessEnv, now: () => number) {
  const db = new Database(dbPath, { fileMustExist: true });
  const store = createCloudStore(db);
  const ttl = env.IMGGEN2_CLOUD_COMPENSATION_TTL_MS
    ? positiveInt(env.IMGGEN2_CLOUD_COMPENSATION_TTL_MS, 'IMGGEN2_CLOUD_COMPENSATION_TTL_MS')
    : DEFAULT_COMPENSATION_TTL_MS;
  const wallet = createWallet(store, { compensationTtlMs: ttl, now });
  return { db, store, wallet };
}

const identityRow = z.object({ id: z.string(), value: z.string() });

export function identityRows(db: Database.Database) {
  return db.prepare("SELECT id, value FROM cloud_records WHERE scope='identity' ORDER BY id").all()
    .map(row => identityRow.parse(row))
    .map(row => ({ id: row.id, accountId: z.string().parse(JSON.parse(row.value)) }));
}

export function dbPathOf(flags: ReadonlyMap<string, string>, env: NodeJS.ProcessEnv) {
  const path = flags.get('db') ?? env.IMGGEN2_CLOUD_DB ?? env.IMGGEN2_CLOUD_DB_PATH;
  if (!path?.trim()) throw new OpsUsageError('--db 또는 IMGGEN2_CLOUD_DB / IMGGEN2_CLOUD_DB_PATH 가 필요하다');
  return path;
}

export const processIo: OpsIo = { out: line => console.log(line), err: line => console.error(line) };

export function isMain(metaUrl: string) {
  return process.argv[1] !== undefined && metaUrl === pathToFileURL(process.argv[1]).href;
}

/** 오류를 stderr 한 줄로 바꾸고 종료 코드를 돌려준다. 경계에서만 쓴다. */
export function reportFailure(error: unknown, io: OpsIo) {
  const code = (error as { code?: unknown }).code;
  io.err(`실패: ${typeof code === 'string' ? code : (error as Error).message}`);
  return error instanceof OpsUsageError ? 2 : 1;
}
