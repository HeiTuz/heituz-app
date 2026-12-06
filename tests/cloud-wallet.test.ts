import test from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import Database from 'better-sqlite3';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCloudStore } from '../cloud/store.ts';
import { createWallet } from '../cloud/wallet.ts';

function fixture(t: test.TestContext) {
  const db = new Database(':memory:');
  let time = 1000;
  const store = createCloudStore(db), wallet = createWallet(store, { compensationTtlMs: 30_000, now: () => time });
  t.after(() => db.close());
  return { db, store, wallet, at(value: number) { time = value; } };
}
function invariant(wallet: ReturnType<typeof createWallet>, account = 'a') {
  const b = wallet.balance(account), entries = wallet.ledger(account);
  assert.equal(b.granted, b.available + b.held + b.spent + b.expired);
  const sum = (kind: string) => entries.filter(e => e.kind === kind).reduce((n, e) => n + e.amount, 0);
  assert.equal(b.granted, sum('grant')); assert.equal(b.spent, sum('commit') - sum('refund'));
  assert.equal(b.held, sum('reserve') - sum('commit') - sum('release'));
  assert.equal(b.expired, sum('expire'));
  assert.ok([b.available, b.held, b.spent, b.expired].every(n => n >= 0));
  return b;
}
test('beta grant is audited and idempotent, accounts cannot share funds', t => {
  const { wallet } = fixture(t);
  const a = wallet.grantBeta('a', 100, 3000, 'beta-1', 'operator');
  assert.equal(a.source, 'adjustment'); assert.equal(a.reason, 'beta');
  assert.deepEqual(wallet.grantBeta('a', 100, 3000, 'beta-1', 'operator'), a);
  assert.throws(() => wallet.grantBeta('a', 101, 3000, 'beta-1', 'operator'), /GRANT_CONFLICT/);
  assert.throws(() => wallet.grantBeta('a', 100, 3000, 'beta-2', ''), /OPERATOR_REQUIRED/);
  assert.equal(invariant(wallet).available, 100); assert.equal(invariant(wallet, 'b').available, 0);
});
test('reserves earliest expiry first and commits once across multiple buckets', t => {
  const { wallet } = fixture(t);
  wallet.grantBeta('a', 100, 4000, 'later', 'op');
  const early = wallet.grantBeta('a', 30, 2000, 'early', 'op');
  const hold = wallet.reserve('a', 'job', 50);
  assert.equal(hold.allocations[0]?.grantId, early.grantId);
  assert.equal(invariant(wallet).held, 50);
  wallet.reserve('a', 'job', 50); wallet.settle('a', 'job', 50); wallet.settle('a', 'job', 50);
  assert.equal(invariant(wallet).spent, 50); assert.equal(wallet.ledger('a').filter(e => e.kind === 'commit').length, 2);
  assert.throws(() => wallet.settle('a', 'job', 0), /TERMINAL_CONFLICT/);
});
test('expiry excludes held credits, repeats safely and compensates expired returns once', t => {
  const f = fixture(t);
  f.wallet.grantBeta('a', 100, 2000, 'cycle-1', 'op'); f.wallet.reserve('a', 'job', 70);
  f.at(2500); f.wallet.expire('a'); f.wallet.expire('a');
  assert.deepEqual(invariant(f.wallet), { granted: 100, available: 0, held: 70, spent: 0, expired: 30, nextExpiry: null });
  f.wallet.grantBeta('a', 40, 5000, 'cycle-2', 'op');
  f.wallet.settle('a', 'job', 0); f.wallet.settle('a', 'job', 0);
  assert.deepEqual(invariant(f.wallet), { granted: 210, available: 110, held: 0, spent: 0, expired: 100, nextExpiry: 5000 });
  f.at(32500); f.wallet.expire('a');
  assert.equal(invariant(f.wallet).expired, 210);
});
test('actual cost below reservation returns remainder into original buckets', t => {
  const { wallet } = fixture(t);
  wallet.grantBeta('a', 100, 2000, 'grant', 'op');
  wallet.reserve('a', 'job', 70); wallet.settle('a', 'job', 15);
  assert.equal(invariant(wallet).available, 85); assert.equal(invariant(wallet).spent, 15);
});
test('insufficient funds, invalid amounts and settlement overflow cannot mutate the ledger', t => {
  const { wallet } = fixture(t);
  wallet.grantBeta('a', 20, 2000, 'grant', 'op');
  const before = wallet.ledger('a');
  assert.throws(() => wallet.reserve('a', 'job', 21), /INSUFFICIENT/);
  assert.throws(() => wallet.reserve('a', 'job', -1));
  assert.deepEqual(wallet.ledger('a'), before);
  wallet.reserve('a', 'job', 20);
  assert.throws(() => wallet.settle('a', 'job', 21), /EXCEEDS_RESERVATION/);
  assert.equal(invariant(wallet).held, 20);
});
test('ledger write failure rolls reservation and terminal settlement back atomically', t => {
  const { wallet, db } = fixture(t);
  wallet.grantBeta('a', 100, 3000, 'grant', 'op');
  db.exec("CREATE TRIGGER fail_entry BEFORE INSERT ON cloud_records WHEN NEW.scope='wallet-entry' BEGIN SELECT RAISE(ABORT,'disk failure'); END");
  assert.throws(() => wallet.reserve('a', 'job', 30), /disk failure/);
  assert.equal(wallet.hold('a', 'job'), undefined); assert.equal(invariant(wallet).available, 100);
  db.exec('DROP TRIGGER fail_entry'); wallet.reserve('a', 'job', 30);
  db.exec("CREATE TRIGGER fail_entry BEFORE INSERT ON cloud_records WHEN NEW.scope='wallet-entry' BEGIN SELECT RAISE(ABORT,'disk failure'); END");
  assert.throws(() => wallet.settle('a', 'job', 30), /disk failure/);
  assert.equal(invariant(wallet).held, 30);
});
test('restart and competing DB connections cannot reserve the same balance twice', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'cloud-wallet-'));
  const db1 = new Database(join(dir, 'cloud.db')), db2 = new Database(join(dir, 'cloud.db'));
  t.after(async () => { db1.close(); db2.close(); await rm(dir, { recursive: true, force: true, maxRetries: 3 }); });
  const one = createWallet(createCloudStore(db1), { compensationTtlMs: 1000, now: () => 100 });
  one.grantBeta('a', 50, 200, 'grant', 'op'); one.reserve('a', 'job', 40);
  const two = createWallet(createCloudStore(db2), { compensationTtlMs: 1000, now: () => 300 });
  assert.throws(() => two.reserve('a', 'different', 20), /INSUFFICIENT/);
  assert.equal(invariant(two).held, 40);
  two.settle('a', 'job', 40);
  assert.equal(invariant(one).spent, 40);
});
test('mixed reservations, partial charges, refunds and expiry preserve ledger sums at every boundary', t => {
  const f = fixture(t);
  for (let cycle = 0; cycle < 12; cycle++) {
    const now = 1000 + cycle * 100;
    f.at(now);
    f.wallet.grantBeta('a', 40, now + 50, `cycle-${cycle}`, 'operator');
    f.wallet.reserve('a', `held-${cycle}`, 13);
    f.wallet.reserve('a', `paid-${cycle}`, 17);
    invariant(f.wallet);
    f.wallet.settle('a', `paid-${cycle}`, 9);
    invariant(f.wallet);
    f.at(now + 50);
    f.wallet.expire('a');
    assert.ok(invariant(f.wallet).held >= 13);
    f.wallet.settle('a', `held-${cycle}`, cycle % 2 ? 0 : 13);
    f.wallet.refund('a', `paid-${cycle}`);
    const settled = invariant(f.wallet);
    f.wallet.refund('a', `paid-${cycle}`);
    f.wallet.expire('a');
    assert.deepEqual(invariant(f.wallet), settled);
  }
});
test('forfeit trims one source down to the kept amount, leaves holds and other sources, and is repeatable', t => {
  const { wallet } = fixture(t);
  wallet.grant({ accountId: 'a', source: 'plan_cycle', reason: 'plan', operatorId: null, amount: 100, expiresAt: 9000, idempotencyKey: 'c1' });
  wallet.grant({ accountId: 'a', source: 'addon', reason: 'addon', operatorId: null, amount: 50, expiresAt: 9500, idempotencyKey: 'ad' });
  wallet.reserve('a', 'job', 120);
  assert.equal(wallet.forfeit('a', 'plan_cycle', 0, 'cap'), 0, 'a held share is not forfeited');
  wallet.settle('a', 'job', 30);
  assert.equal(wallet.forfeit('a', 'plan_cycle', 20, 'cap-2'), 50);
  assert.equal(wallet.forfeit('a', 'plan_cycle', 20, 'cap-2'), 0);
  const b = invariant(wallet);
  assert.deepEqual({ available: b.available, expired: b.expired, spent: b.spent }, { available: 70, expired: 50, spent: 30 });
  assert.equal(wallet.forfeit('a', 'plan_cycle', 0, 'end'), 20);
  assert.equal(invariant(wallet).available, 50, 'the addon credits stay');
});
test('revoke expires the unspent share of one grant, keeps spent credits, and returns held credits without compensation', t => {
  const f = fixture(t);
  f.wallet.grant({ accountId: 'a', source: 'plan_cycle', reason: 'plan', operatorId: null, amount: 100, expiresAt: 9000, idempotencyKey: 'pay-1' });
  f.wallet.reserve('a', 'spent', 30); f.wallet.settle('a', 'spent', 30);
  f.wallet.reserve('a', 'held', 20);
  assert.deepEqual(f.wallet.revoke('a', 'pay-1', 'refund'), { revoked: 50, unrecovered: 50 });
  assert.deepEqual(f.wallet.revoke('a', 'pay-1', 'refund'), { revoked: 0, unrecovered: 50 });
  assert.deepEqual(f.wallet.revoke('a', 'never-granted', 'refund'), { revoked: 0, unrecovered: 0 });
  f.wallet.settle('a', 'held', 0);
  const b = invariant(f.wallet);
  assert.deepEqual({ available: b.available, held: b.held, spent: b.spent, expired: b.expired, granted: b.granted }, { available: 0, held: 0, spent: 30, expired: 70, granted: 100 });
});
test('nextExpiring sums the earliest-expiring usable share', t => {
  const { wallet } = fixture(t);
  assert.equal(wallet.nextExpiring('a'), null);
  wallet.grantBeta('a', 10, 3000, 'late', 'op'); wallet.grantBeta('a', 7, 2000, 'early-1', 'op'); wallet.grantBeta('a', 5, 2000, 'early-2', 'op');
  assert.deepEqual(wallet.nextExpiring('a'), { at: 2000, amount: 12 });
});

test('listWhere filters by accountId and state through the expression indexes', () => {
  const db = new Database(':memory:'), store = createCloudStore(db);
  store.put('bucket', 'b2', { accountId: 'a', n: 2 });
  store.put('bucket', 'b1', { accountId: 'a', n: 1 });
  store.put('bucket', 'b3', { accountId: 'b', n: 3 });
  store.put('job', 'j1', { accountId: 'a', state: 'accepted' });
  store.put('job', 'j2', { accountId: 'a', state: 'succeeded' });
  const any = z.object({ n: z.number().optional() }).passthrough();
  assert.deepEqual(store.listWhere('bucket', 'accountId', ['a'], any).map(r => r.n), [1, 2]);
  assert.deepEqual(store.listWhere('job', 'state', ['accepted', 'failed'], any), [{ accountId: 'a', state: 'accepted' }]);
  const plan = db.prepare("EXPLAIN QUERY PLAN SELECT value FROM cloud_records WHERE scope=? AND json_extract(value, '$.accountId') IN (?)")
    .all('bucket', 'a').map(r => JSON.stringify(r)).join();
  assert.match(plan, /cloud_records_accountId/);
});

test('skipTrial excludes trial buckets and expired trial returns do not create compensation buckets', t => {
  const f = fixture(t);
  f.wallet.grant({ accountId: 'a', source: 'trial', reason: 'daily', operatorId: null, amount: 10, expiresAt: 2000, idempotencyKey: 'trial-1' });
  f.wallet.grant({ accountId: 'a', source: 'addon', reason: 'pack', operatorId: null, amount: 15, expiresAt: 9000, idempotencyKey: 'addon-1' });
  assert.equal(f.wallet.trialAvailable('a'), 10);
  const hold = f.wallet.reserve({ accountId: 'a', requestId: 'paid-only', amount: 12, skipTrial: true });
  assert.equal(hold.allocations.length, 1);
  assert.equal(f.wallet.trialAvailable('a'), 10);
  f.wallet.reserve({ accountId: 'a', requestId: 'trial-hold', amount: 10 });
  f.at(2500);
  f.wallet.settle('a', 'trial-hold', 0);
  const b = invariant(f.wallet);
  assert.deepEqual({ available: b.available, held: b.held, expired: b.expired, granted: b.granted }, { available: 3, held: 12, expired: 10, granted: 25 });
});
