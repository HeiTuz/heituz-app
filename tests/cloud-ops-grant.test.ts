import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import { createCloudStore } from '../cloud/store.ts';
import { createWallet } from '../cloud/wallet.ts';
import { runGrantBeta } from '../cloud/ops/grant-beta.ts';

const NOW = 1_000;
const EXPIRES = new Date(Date.UTC(2030, 0, 1)).toISOString();
const env = {};

function tempDb() {
  const path = join(mkdtempSync(join(tmpdir(), 'cloud-ops-grant-')), 'cloud.db');
  const db = new Database(path);
  const store = createCloudStore(db);
  store.put('identity', JSON.stringify(['https://issuer.example', 'secret-subject']), 'acct-1');
  db.close();
  return path;
}

function run(argv: string[]) {
  const lines: string[] = [];
  runGrantBeta(argv, { out: line => lines.push(line), err: () => undefined }, env, () => NOW);
  return JSON.parse(lines.join('\n'));
}

const grant = (db: string, extra: string[] = []) => ['grant', '--db', db, '--account', 'acct-1', '--amount', '50',
  '--expires-at', EXPIRES, '--key', 'beta-1', '--operator', 'op-1', ...extra];

test('accounts lists accountId and issuer without the subject', () => {
  const db = tempDb();
  const accounts = run(['accounts', '--db', db]);
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].accountId, 'acct-1');
  assert.equal(accounts[0].issuer, 'https://issuer.example');
  assert.equal(JSON.stringify(accounts).includes('secret-subject'), false);
});

test('granting twice with the same key changes the balance once', () => {
  const db = tempDb();
  const first = run(grant(db));
  const second = run(grant(db));
  assert.equal(first.replayed, false);
  assert.equal(second.replayed, true);
  assert.equal(second.grantId, first.grantId);
  assert.equal(second.balance.available, 50);
  assert.equal(run(['accounts', '--db', db])[0].balance.granted, 50);
  const check = new Database(db);
  const wallet = createWallet(createCloudStore(check), { compensationTtlMs: 1000, now: () => NOW });
  assert.equal(wallet.ledger('acct-1').length, 1);
  check.close();
});

test('same key with a different amount is a conflict and changes nothing', () => {
  const db = tempDb();
  run(grant(db));
  const args = grant(db);
  args[args.indexOf('50')] = '60';
  assert.throws(() => run(args), { code: 'CREDIT_GRANT_CONFLICT' });
  assert.equal(run(['accounts', '--db', db])[0].balance.granted, 50);
});

test('missing key, unknown account, bad amount and missing database are refused', () => {
  const db = tempDb();
  const withoutKey = grant(db);
  withoutKey.splice(withoutKey.indexOf('--key'), 2);
  assert.throws(() => run(withoutKey), /--key/);
  assert.throws(() => run(grant(db).map(v => v === 'acct-1' ? 'nobody' : v)), /알 수 없는 accountId/);
  assert.throws(() => run(grant(db).map(v => v === '50' ? '-3' : v)), /--amount/);
  assert.throws(() => run(['accounts', '--db', join(tmpdir(), 'cloud-ops-missing-nope.db')]));
});
