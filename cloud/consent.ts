import type express from 'express';
import { BETA_CONSENT_VERSION, consentRecordSchema, consentRequestSchema, type ConsentRecord } from '../shared/cloud/consent.js';
import type { CloudAuth } from './auth.js';
import { bearer } from './app.js';
import { CloudError } from './errors.js';
import type { CloudStore } from './store.js';
import type { CloudWallet } from './wallet.js';
import { readTombstonesForAccount } from './tombstone.js';

const recordId = (accountId: string, version: string) => `${accountId}:${version}`;

/** 가드와 지갑 응답이 같은 기준(현재 판 기록)으로 본다. */
export const hasCurrentConsent = (store: CloudStore, accountId: string) => {
  const record = store.get('consent', recordId(accountId, BETA_CONSENT_VERSION), consentRecordSchema);
  return !!record && record.ageConfirmed !== false;
};

export type FirstGrant = { readonly wallet: CloudWallet; readonly credits: number; readonly days: number };
export const FIRST_GRANT_KEY = 'first-consent';

/**
 * 처음 동의한 시각을 남긴다. 같은 판을 다시 보내도 시각은 바뀌지 않는다.
 * firstGrant.credits > 0이면 계정의 첫 동의 기록을 만드는 같은 트랜잭션에서 베타 크레딧을 한 번 지급한다.
 * 이미 동의 기록이 하나라도 있는 계정에는 지급하지 않는다.
 */
export function mountCloudConsent(app: express.Express, auth: CloudAuth, store: CloudStore, now: () => number, required: boolean, firstGrant?: FirstGrant) {
  const account = (req: express.Request) => auth.account(bearer(req.headers.authorization));
  app.post('/v1/consents', (req, res) => {
    const token = bearer(req.headers.authorization);
    const accountId = auth.account(token);
    const { version, ageConfirmed, platform: requestedPlatform } = consentRequestSchema.parse(req.body);
    const platform = requestedPlatform ?? auth.sessionPlatform?.(token, true);
    const id = recordId(accountId, version);
    const record = store.transaction(() => {
      const existing = store.get('consent', id, consentRecordSchema);
      if (existing && existing.ageConfirmed !== false) return existing;
      if (ageConfirmed === false) throw new CloudError('CLOUD_INPUT_INVALID', 400);
      const first = !store.listWhere('consent', 'accountId', [accountId], consentRecordSchema).length;
      const alreadyGranted = readTombstonesForAccount(store, accountId).some(tombstone => tombstone.firstConsentGranted);
      const created: ConsentRecord = {
        accountId,
        version,
        acceptedAt: now(),
        ...(ageConfirmed !== undefined ? { ageConfirmed } : {}),
        ...(platform !== undefined ? { platform } : {}),
      };
      store.put('consent', id, created);
      if (first && !alreadyGranted && firstGrant && firstGrant.credits > 0 && auth.creditAccess(accountId).creditAccess !== false) {
        firstGrant.wallet.grantBeta(accountId, firstGrant.credits, created.acceptedAt + firstGrant.days * 86400_000, FIRST_GRANT_KEY, 'first-consent');
      }
      return created;
    });
    res.json(record);
  });
  if (!required) return;
  // 가드는 현재 판 기록만 인정한다. 옛 판은 로그인만 통과시키고 크레딧·분할은 새 판 재동의를 거친다.
  const guard: express.RequestHandler = (req, _res, next) => {
    if (!hasCurrentConsent(store, account(req))) throw new CloudError('CLOUD_CONSENT_REQUIRED', 403);
    next();
  };
  app.post('/v1/quotes', guard);
  app.post('/v1/jobs', guard);
  app.post('/v1/segments', guard);
  app.post('/v1/wallet/daily-free', guard);
}
