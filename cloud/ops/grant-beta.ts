import { z } from 'zod';
import type Database from 'better-sqlite3';
import type { CloudStore } from '../store.js';
import type { CloudWallet } from '../wallet.js';
import { dbPathOf, identityRows, isMain, openOps, OpsUsageError, parseFlags, positiveInt, processIo, reportFailure, requireFlag, type OpsIo } from './common.js';

/**
 * 운영자 베타 크레딧 지급 CLI.
 *   accounts --db <path>
 *   grant --db <path> --account <id> --amount <n> --expires-at <ISO> --key <멱등키> --operator <id>
 * 같은 키로 같은 내용을 다시 지급하면 잔액은 한 번만 바뀐다. 결제나 외부 호출은 없다.
 */
const accountKey = (account: string, key: string) => JSON.stringify([account, key]);

export function listAccounts(db: Database.Database, wallet: CloudWallet) {
  return identityRows(db).map(row => ({ issuer: issuerOf(row.id), accountId: row.accountId,
    balance: wallet.balance(row.accountId) }));
}

function issuerOf(identityKey: string) {
  const parsed: unknown = JSON.parse(identityKey);
  return z.tuple([z.string(), z.string()]).parse(parsed)[0]; // sub는 출력하지 않는다.
}

export interface GrantArgs { accountId: string; amount: number; expiresAt: number; idempotencyKey: string; operatorId: string }

export function grantBetaCredits(db: Database.Database, store: CloudStore, wallet: CloudWallet, args: GrantArgs) {
  if (!identityRows(db).some(row => row.accountId === args.accountId)) {
    throw new OpsUsageError(`알 수 없는 accountId: ${args.accountId}`);
  }
  const replayed = store.get('grant-key', accountKey(args.accountId, args.idempotencyKey), z.string()) !== undefined;
  const bucket = wallet.grantBeta(args.accountId, args.amount, args.expiresAt, args.idempotencyKey, args.operatorId);
  return { replayed, grantId: bucket.grantId, balance: wallet.balance(args.accountId) };
}

function parseGrant(flags: ReadonlyMap<string, string>): GrantArgs {
  const expiresAt = Date.parse(requireFlag(flags, 'expires-at'));
  if (Number.isNaN(expiresAt)) throw new OpsUsageError('--expires-at 은(는) ISO 날짜여야 한다');
  return { accountId: requireFlag(flags, 'account'), amount: positiveInt(requireFlag(flags, 'amount'), 'amount'),
    expiresAt, idempotencyKey: requireFlag(flags, 'key'), operatorId: requireFlag(flags, 'operator') };
}

export function runGrantBeta(argv: readonly string[], io: OpsIo, env: NodeJS.ProcessEnv = process.env, now = Date.now) {
  const [command, ...rest] = argv;
  if (command !== 'accounts' && command !== 'grant') throw new OpsUsageError('사용법: accounts | grant');
  const flags = parseFlags(rest);
  const { db, store, wallet } = openOps(dbPathOf(flags, env), env, now);
  try {
    const result = command === 'accounts' ? listAccounts(db, wallet) : grantBetaCredits(db, store, wallet, parseGrant(flags));
    io.out(JSON.stringify(result, null, 2));
  } finally { db.close(); }
}

if (isMain(import.meta.url)) {
  try { runGrantBeta(process.argv.slice(2), processIo); }
  catch (error) { process.exitCode = reportFailure(error, processIo); }
}
