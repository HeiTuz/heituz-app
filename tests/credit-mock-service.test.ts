import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { executionTestProcess } from './_executionTestProcess.ts';
import type { CreditFixture } from './_creditMockFixture.ts';
if (executionTestProcess(import.meta.url)) {
  const home = await mkdtemp(join(tmpdir(), 'imggen2-credit-fixture-'));
  Object.assign(process.env, { HOME: home, IMGGEN2_CONFIG_DIR: home, IMGGEN2_DB_PATH: join(home, 'unused.db'),
    DOTENV_CONFIG_PATH: join(home, 'empty.env'), IMGGEN2_LOG_LEVEL: 'silent' });
  await writeFile(join(home, 'empty.env'), ''); await writeFile(join(home, 'config.json'), '{}');
  const { creditFixture, input, mapping, pricing } = await import('./_creditMockFixture.ts');
  const { createMockCreditService } = await import('../lib/credits/service.ts');
  test.after(() => rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  async function fixture(run: (f: CreditFixture, path: string) => Promise<void>) {
    const path = join(home, `${crypto.randomUUID()}.db`), f = creditFixture(path);
    const saved = globalThis.fetch; globalThis.fetch = async () => { throw Error('REAL_NETWORK_FORBIDDEN'); };
    try { await run(f, path); } finally { globalThis.fetch = saved; if (f.db.open) f.db.close(); }
  }
  test('quote → repeated explicit click → one reserve/submission; receipt requestId matches credit ledger', () => fixture(async (f, path) => {
    const s = f.service(), quote = s.quote('fixture-account', input);
    assert.equal(quote.chargeCredits, 7); assert.ok(!JSON.stringify(quote).includes('provider'));
    const job = s.reserve('fixture-account', quote.quoteId, 'click-1', input);
    assert.deepEqual(s.reserve('fixture-account', quote.quoteId, 'click-1', input), job);
    f.advance(); assert.equal(s.reserve('fixture-account', quote.quoteId, 'click-1', input).requestId, job.requestId);
    assert.throws(() => s.reserve('fixture-account', quote.quoteId, 'another-click', input), /QUOTE_USED/);
    const other = creditFixture(path);
    try { await Promise.all([s.execute('fixture-account', job.requestId), other.service().execute('fixture-account', job.requestId)]); }
    finally { other.db.close(); }
    assert.equal(f.counters().creates, 1);
    assert.equal((await f.receiptStore.read(job.requestId))?.taskId, 'fixture-task-1');
    assert.deepEqual(f.store.wallet('fixture-account'), { available: 23, held: 7, spent: 0 });
    assert.deepEqual(f.store.ledger(job.requestId).map(e => [e.requestId,e.quoteId,e.kind]), [[job.requestId,quote.quoteId,'reserve']]);
    assert.ok(!JSON.stringify(s.status('fixture-account', job.requestId)).includes('987654'));
  }));
  test('success duplicate callbacks/polls commit once; local result retry never recharges or replaces original', () => fixture(async f => {
    const s = f.service(), quote = s.quote('fixture-account', input), job = s.reserve('fixture-account', quote.quoteId, 'success', input);
    await s.execute('fixture-account', job.requestId); f.remote('success');
    for (let i = 0; i < 5; i++) await s.reconcile('fixture-account', job.requestId);
    const evidence = { binding: { ...mapping, taskId: 'fixture-task-1' }, state: 'success' as const, charge: 'charged' as const };
    for (let i = 0; i < 5; i++) s.applyProviderEvidence(job.requestId, evidence);
    s.applyProviderEvidence(job.requestId, { ...evidence, state: 'accepted' });
    const result = { resultId: 'owned-result-1', storageKey: 'fixture/result.png', contentHash: 'fixture-hash' };
    s.saveResult('fixture-account', job.requestId, result); s.saveResult('fixture-account', job.requestId, result);
    assert.throws(() => s.saveResult('fixture-account', job.requestId, { ...result, resultId: 'overwrite' }), /RESULT_CONFLICT/);
    assert.deepEqual(f.store.wallet('fixture-account'), { available: 23, held: 0, spent: 7 });
    assert.deepEqual(f.store.ledger(job.requestId).map(e => e.kind), ['reserve','commit']);
    assert.deepEqual(f.counters(), { creates: 1, queries: 1 });
  }));
  test('confirmed uncharged failure releases once; conflicting terminal callback cannot refund success', () => fixture(async f => {
    const s = f.service(), q = s.quote('fixture-account', input), j = s.reserve('fixture-account', q.quoteId, 'failure', input);
    await s.execute('fixture-account', j.requestId); f.remote('failed');
    await s.reconcile('fixture-account', j.requestId); await s.reconcile('fixture-account', j.requestId);
    const evidence = { binding: { ...mapping, taskId: 'fixture-task-1' }, state: 'failed' as const, charge: 'not-charged' as const };
    s.applyProviderEvidence(j.requestId, evidence);
    assert.throws(() => s.applyProviderEvidence(j.requestId, { ...evidence, state: 'success', charge: 'charged' }), /TERMINAL_CONFLICT/);
    assert.deepEqual(f.store.wallet('fixture-account'), { available: 30, held: 0, spent: 0 });
    assert.deepEqual(f.store.ledger(j.requestId).map(e => e.kind), ['reserve','release']);
  }));
  test('unknown restart/TTL keeps hold and never resubmits, infers failure or switches provider', () => fixture(async (f, path) => {
    const s = f.service(), q = s.quote('fixture-account', input), j = s.reserve('fixture-account', q.quoteId, 'unknown', input);
    f.unknown(); assert.equal((await s.execute('fixture-account', j.requestId)).state, 'unknown');
    f.advance(); const reopened = creditFixture(path);
    try {
      reopened.mappings['fixture-image'] = { ...mapping, providerId: 'fal', mappingVersion: 'fixture-v2' };
      const next = reopened.service();
      await next.execute('fixture-account', j.requestId); await next.reconcile('fixture-account', j.requestId);
      assert.equal(next.status('fixture-account', j.requestId).state, 'unknown');
      assert.deepEqual(reopened.counters(), { creates: 0, queries: 0 });
      assert.equal(reopened.store.job(j.requestId)?.binding.providerId, 'kie');
      assert.deepEqual(reopened.store.wallet('fixture-account'), { available: 23, held: 7, spent: 0 });
      assert.equal(reopened.store.ledger(j.requestId).length, 1);
    } finally { reopened.db.close(); }
    assert.equal(f.counters().creates, 1);
  }));
  test('mapping change pins accepted task; wrong callback identity and customer ownership reject', () => fixture(async f => {
    const s = f.service(), q = s.quote('fixture-account', input), j = s.reserve('fixture-account', q.quoteId, 'mapping', input);
    await s.execute('fixture-account', j.requestId);
    let falCalls = 0;
    f.providers.fal = { mockOnly: true, submit: async () => { falCalls++; throw Error('NO_FALLBACK'); }, inspect: async () => { falCalls++; throw Error('NO_FALLBACK'); } };
    f.mappings['fixture-image'] = { ...mapping, providerId: 'fal', mappingVersion: 'v2' };
    f.remote('success'); await f.service().reconcile('fixture-account', j.requestId);
    assert.equal(falCalls, 0); assert.equal(f.counters().creates, 1);
    assert.throws(() => s.applyProviderEvidence(j.requestId, { binding: { ...mapping, providerId: 'fal', taskId: 'fixture-task-1' }, state: 'success', charge: 'charged' }), /BINDING_CONFLICT/);
    assert.throws(() => s.status('another-account', j.requestId), /NOT_FOUND/);
    const newQuote = f.service().quote('fixture-account', input), next = f.service().reserve('fixture-account', newQuote.quoteId, 'new-request', input);
    assert.equal(f.store.job(next.requestId)?.binding.providerId, 'fal');
  }));
  test('invalid/expired/insufficient/conflicting quotes cannot hold credits or submit', () => fixture(async f => {
    const s = f.service(); assert.throws(() => s.quote('fixture-account', { ...input, options: { ...input.options, resolution: 'unknown' } }), /PRICING_UNAVAILABLE/);
    const q = s.quote('fixture-account', input);
    assert.throws(() => s.reserve('another-account', q.quoteId, 'key', input), /QUOTE_INVALID/);
    assert.throws(() => s.reserve('fixture-account', q.quoteId, 'key', { ...input, prompt: 'changed' }), /QUOTE_INVALID/);
    f.advance(); assert.throws(() => s.reserve('fixture-account', q.quoteId, 'key', input), /QUOTE_EXPIRED/);
    const next = s.quote('fixture-account', input); f.store.putWallet('fixture-account', { available: 3, held: 0, spent: 0 });
    assert.throws(() => s.reserve('fixture-account', next.quoteId, 'key', input), /INSUFFICIENT/);
    f.store.putWallet('fixture-account', { available: 30, held: 0, spent: 0 });
    s.reserve('fixture-account', next.quoteId, 'key', input);
    assert.throws(() => s.reserve('fixture-account', next.quoteId, 'key', { ...input, prompt: 'different' }), /IDEMPOTENCY_CONFLICT/);
    assert.equal(f.counters().creates, 0); assert.equal(f.store.wallet('fixture-account')?.held, 7);
    assert.equal(pricing.fixtureOnly, true);
  }));
  test('failed billing certainty stays unknown; transaction rollback permits safe settlement retry', () => fixture(async f => {
    const s = f.service(), q = s.quote('fixture-account', input), j = s.reserve('fixture-account', q.quoteId, 'atomic', input);
    await s.execute('fixture-account', j.requestId);
    const binding = { ...mapping, taskId: 'fixture-task-1' };
    s.applyProviderEvidence(j.requestId, { binding, state: 'failed', charge: 'unknown' });
    assert.equal(s.status('fixture-account', j.requestId).state, 'unknown');
    f.db.exec("CREATE TRIGGER fixture_abort BEFORE INSERT ON _meta WHEN NEW.key LIKE 'credit.mock.ledger.%' AND json_extract(NEW.value,'$.kind')='commit' BEGIN SELECT RAISE(ABORT,'fixture storage failure'); END");
    const evidence = { binding, state: 'success' as const, charge: 'charged' as const };
    assert.throws(() => s.applyProviderEvidence(j.requestId, evidence), /storage failure/);
    assert.deepEqual(f.store.wallet('fixture-account'), { available: 23, held: 7, spent: 0 });
    assert.equal(s.status('fixture-account', j.requestId).state, 'unknown'); assert.equal(f.store.ledger(j.requestId).length, 1);
    f.db.exec('DROP TRIGGER fixture_abort'); s.applyProviderEvidence(j.requestId, evidence); s.applyProviderEvidence(j.requestId, evidence);
    assert.deepEqual(f.store.wallet('fixture-account'), { available: 23, held: 0, spent: 7 });
    assert.equal(f.store.ledger(j.requestId).length, 2); assert.equal(f.counters().creates, 1);
  }));
  test('reservation transaction failure rolls back balance, quote consumption and idempotency together', () => fixture(async f => {
    const s = f.service(), q = s.quote('fixture-account', input);
    f.db.exec("CREATE TRIGGER fixture_reserve_abort BEFORE INSERT ON _meta WHEN NEW.key LIKE 'credit.mock.ledger.%' BEGIN SELECT RAISE(ABORT,'fixture reserve failure'); END");
    assert.throws(() => s.reserve('fixture-account', q.quoteId, 'atomic-reserve', input), /reserve failure/);
    assert.deepEqual(f.store.wallet('fixture-account'), { available: 30, held: 0, spent: 0 });
    assert.equal(f.store.request('fixture-account', 'atomic-reserve'), undefined); assert.equal(f.store.quote(q.quoteId)?.usedRequestId, undefined);
    f.db.exec('DROP TRIGGER fixture_reserve_abort');
    const j = s.reserve('fixture-account', q.quoteId, 'atomic-reserve', input);
    assert.equal(f.store.ledger(j.requestId).length, 1); assert.equal(f.counters().creates, 0);
  }));
  test('acceptance persistence failure reopens via existing provider receipt without another submission', () => fixture(async (f, path) => {
    const s = f.service(), q = s.quote('fixture-account', input), j = s.reserve('fixture-account', q.quoteId, 'post-acceptance', input);
    f.db.exec("CREATE TRIGGER fixture_accept_abort BEFORE UPDATE ON _meta WHEN NEW.key LIKE 'credit.mock.job.%' AND json_extract(NEW.value,'$.state')='accepted' BEGIN SELECT RAISE(ABORT,'fixture acceptance failure'); END");
    await assert.rejects(s.execute('fixture-account', j.requestId), /acceptance failure/);
    assert.equal(f.store.job(j.requestId)?.state, 'submitting');
    assert.equal((await f.receiptStore.read(j.requestId))?.taskId, 'fixture-task-1');
    f.db.exec('DROP TRIGGER fixture_accept_abort'); f.db.close();
    const reopened = creditFixture(path);
    try {
      const next = reopened.service();
      await next.execute('fixture-account', j.requestId);
      assert.equal(reopened.counters().creates, 0);
      reopened.remote('success'); await next.reconcile('fixture-account', j.requestId);
      assert.equal(next.status('fixture-account', j.requestId).state, 'success');
      assert.deepEqual(reopened.counters(), { creates: 0, queries: 1 });
      assert.deepEqual(reopened.store.wallet('fixture-account'), { available: 23, held: 0, spent: 7 });
      assert.equal(reopened.store.ledger(j.requestId).length, 2);
    } finally { reopened.db.close(); }
  }));
  test('non-fixture prices and non-mock providers cannot construct this local test service', () => fixture(async f => {
    const options = { store: f.store, pricing, mappings: f.mappings, providers: f.providers };
    assert.throws(() => createMockCreditService({ ...options, pricing: { ...pricing, fixtureOnly: false } as never }), /MOCK_ONLY/);
    assert.throws(() => createMockCreditService({ ...options, providers: { kie: { ...f.provider, mockOnly: false } as never } }), /MOCK_ONLY/);
    const s = createMockCreditService(options), q = s.quote('fixture-account', input);
    const j = s.reserve('fixture-account', q.quoteId, 'runtime-guard', input);
    f.providers.kie = { ...f.provider, mockOnly: false } as never;
    await assert.rejects(s.execute('fixture-account', j.requestId), /PROVIDER_UNAVAILABLE/);
    assert.equal(f.counters().creates, 0);
  }));
}
