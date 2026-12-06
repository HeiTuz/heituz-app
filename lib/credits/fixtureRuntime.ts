import { createHash, randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { createCreditStore } from './store.js';
import { createMockCreditService } from './service.js';
import { createDbKieTaskStore } from '../kie/dbTaskStore.js';
import { developmentFixturePricing, DEVELOPMENT_MODELS } from './developmentPricing.js';
import type { DevelopmentPolicy } from './developmentPolicy.js';
import type { CreditJob, ProviderEvidence, MockCreditProvider } from './types.js';
export function creditFixtureEnabled(env: NodeJS.ProcessEnv = process.env) {
  if (env.IMGGEN2_CREDIT_FIXTURE !== '1') return false;
  if (env.NODE_ENV !== 'development' || env.IMGGEN2_HOST !== '127.0.0.1') throw Error('CREDIT_FIXTURE_DEVELOPMENT_ONLY');
  return true;
}
export const FIXTURE_MODELS = [{ id: 'fixture-standard', label: '시험 모델 A', credits: 7 },
  { id: 'fixture-premium', label: '시험 모델 B', credits: 9 }];
export const FIXTURE_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"><rect width="640" height="480" fill="#e6eef8"/><text x="320" y="230" text-anchor="middle" fill="#264566" font-size="30">LOCAL MOCK RESULT</text><text x="320" y="280" text-anchor="middle" fill="#264566" font-size="18">No paid generation</text></svg>';
export function createCreditFixtureRuntime(db: Database.Database, settings: { now?: () => number; pricing?: boolean; balance?: number; policy?:DevelopmentPolicy } = {}) {
  const store = createCreditStore(db), receipts = createDbKieTaskStore(db);
  const read = <T>(key: string): T | undefined => {
    const row = db.prepare('SELECT value FROM _meta WHERE key=?').get(key) as { value: string } | undefined;
    return row ? JSON.parse(row.value) as T : undefined;
  };
  const put = (key: string, value: unknown) => db.prepare('INSERT INTO _meta(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, JSON.stringify(value));
  const provider = fixtureProvider(receipts, read, put);
  const rates = Object.fromEntries(FIXTURE_MODELS.map(model => [model.id, Object.fromEntries(['1:1','16:9'].flatMap(ratio =>
    ['1K','2K'].map(res => [JSON.stringify([ratio,res,null]), res === '1K' ? model.credits : model.credits + 3])))]));
  const service = createMockCreditService({ store, pricing: settings.pricing!==false&&settings.policy?developmentFixturePricing(settings.policy):{ fixtureOnly: true, version: 'TEST-NOT-SALES', rates: settings.pricing === false ? {} : rates },
    mappings: Object.fromEntries(FIXTURE_MODELS.map(model => [model.id, { providerId: 'kie', providerModelId: 'gpt-image-2-text-to-image',
      mappingVersion: 'fixture-only-v1', providerCost: { currency: 'USD' as const, amountMicros: 123456 } }])),
    providers: { kie: provider }, ...(settings.now ? { now: settings.now } : {}), quoteTtlMs: 15_000 });
  return { store, service, pricingConfigured: settings.pricing !== false,
    models:settings.policy?DEVELOPMENT_MODELS:FIXTURE_MODELS.map(({id,label})=>({id,label})),
    resolutions:settings.policy?['1K','2K','4K']:['1K','2K'],
    pricingLabel:settings.policy?'개발 잠정 가격':'시험 가격',policyVersion:settings.policy?.version??'TEST-NOT-SALES',
    newSession() {
      const token = randomUUID(), accountId = randomUUID(); put('credit.fixture.session.' + token, accountId);
      store.putWallet(accountId, { available: settings.balance ?? 30, held: 0, spent: 0 }); return token;
    },
    account: (token: string) => read<string>('credit.fixture.session.' + token),
    setOutcome(requestId: string, outcome: string) {
      const key = 'credit.fixture.outcome.' + requestId, previous = read<string>(key);
      if (previous && previous !== outcome) throw Error('CREDIT_FIXTURE_OUTCOME_CONFLICT');
      if (!previous) put(key, outcome);
    },
  };
}
function fixtureProvider(receipts: ReturnType<typeof createDbKieTaskStore>, read: <T>(key: string) => T | undefined,
  put: (key: string, value: unknown) => unknown): MockCreditProvider {
  function evidence(job: CreditJob, state: ProviderEvidence['state'], taskId?: string): ProviderEvidence {
    return { binding: { ...job.binding, ...(taskId ? { taskId } : {}) }, state,
      charge: state === 'failed' ? 'not-charged' : state === 'success' ? 'charged' : 'unknown' };
  }
  return { mockOnly: true,
    async submit(job) {
      const outcome = read<string>('credit.fixture.outcome.' + job.requestId);
      const taskId = outcome === 'unknown' ? undefined : 'mock-' + randomUUID();
      const receipt = { requestId: job.requestId, fingerprint: createHash('sha256').update(job.inputDigest).digest('hex'),
        status: taskId ? 'accepted' as const : 'unknown' as const, ...(taskId ? { taskId } : {}) };
      if (!await receipts.reserve(receipt)) throw Error('FIXTURE_SUBMIT_DUPLICATE');
      return evidence(job, taskId ? 'accepted' : 'unknown', taskId);
    },
    async inspect(job) {
      const receipt = await receipts.read(job.requestId);
      if (!receipt?.taskId) return evidence(job, 'unknown');
      const key = 'credit.fixture.polls.' + job.requestId, polls = (read<number>(key) ?? 0) + 1; put(key, polls);
      const state = polls < 2 ? 'accepted' : read<string>('credit.fixture.outcome.' + job.requestId) === 'failed' ? 'failed' : 'success';
      receipt.status = state; await receipts.write(receipt); return evidence(job, state, receipt.taskId);
    } };
}
export type CreditFixtureRuntime = ReturnType<typeof createCreditFixtureRuntime>;
