import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parseNativeAuthPayload,
  parseStoredCloudSession,
  REFRESH_WINDOW_MS,
  resolveCloudConfig,
  sessionNeedsRefresh,
} from './cloudSessionStore';

const ORACLE_URL = 'https://heituz-cloud.203.0.113.10.sslip.io';
const LOCAL_URL = 'http://127.0.0.1:8231';
const ACCOUNT_ID = '123e4567-e89b-12d3-a456-426614174000';

test('환경 변수가 모두 비어 있으면 dev·release 모두 오프라인(클라우드 비활성)을 유지한다', () => {
  for (const isDev of [true, false]) {
    const cfg = resolveCloudConfig(undefined, undefined, isDev);
    assert.deepEqual(cfg, {
      isLocalFixtureCloud: false,
      isRemoteCloud: false,
      cloudBaseUrl: '',
      localCloudEnabled: false,
    });
  }
});

test('__DEV__에서 로컬 픽스처 URL이 지정되면 원격 URL보다 우선한다', () => {
  const cfg = resolveCloudConfig(LOCAL_URL, ORACLE_URL, true);
  assert.deepEqual(cfg, {
    isLocalFixtureCloud: true,
    isRemoteCloud: false,
    cloudBaseUrl: LOCAL_URL,
    localCloudEnabled: true,
  });
});

test('Release 빌드에서는 로컬 픽스처 URL을 무시하고 유효한 HTTPS 원격 서버에 연결한다', () => {
  const cfg = resolveCloudConfig(LOCAL_URL, `  ${ORACLE_URL}  `, false);
  assert.deepEqual(cfg, {
    isLocalFixtureCloud: false,
    isRemoteCloud: true,
    cloudBaseUrl: ORACLE_URL,
    localCloudEnabled: true,
  });
});

test('원격 서버 URL은 경로 없는 https origin만 허용한다', () => {
  for (const invalid of ['http://heituz-cloud.example.com', `${ORACLE_URL}/v1`, `${ORACLE_URL}/`, 'https://a b.com', '']) {
    const cfg = resolveCloudConfig(undefined, invalid, false);
    assert.equal(cfg.isRemoteCloud, false, invalid);
    assert.equal(cfg.localCloudEnabled, false, invalid);
    assert.equal(cfg.cloudBaseUrl, '', invalid);
  }
});

test('저장 세션과 네이티브 Google 로그인 응답을 경계에서 검증한다', () => {
  const expiresAt = 2_000_000_000_000;
  const flat = parseNativeAuthPayload(JSON.stringify({
    token: 'tok-1', accountId: ACCOUNT_ID, email: 'user@example.com', expiresAt,
  }));
  assert.deepEqual(flat, { token: 'tok-1', accountId: ACCOUNT_ID, email: 'user@example.com', expiresAt });

  const nestedNoEmail = parseStoredCloudSession({
    token: 'tok-2', expiresAt, session: { accountId: ACCOUNT_ID, email: null },
  });
  assert.deepEqual(nestedNoEmail, { token: 'tok-2', accountId: ACCOUNT_ID, expiresAt });

  assert.equal(parseStoredCloudSession({ token: 'tok', accountId: 'not-a-uuid', expiresAt }), null);
  assert.equal(parseStoredCloudSession({ token: '', accountId: ACCOUNT_ID, expiresAt }), null);
  assert.equal(parseStoredCloudSession({ token: 'tok', accountId: ACCOUNT_ID, expiresAt: 0 }), null);
  assert.throws(() => parseNativeAuthPayload('not-json'), /CLOUD_LOGIN_RESPONSE_INVALID/);
  assert.throws(() => parseNativeAuthPayload(JSON.stringify({ token: 'tok' })), /CLOUD_LOGIN_SESSION_INVALID/);
});

test('만료 7일 이내이거나 이미 만료된 세션만 자동 갱신 대상으로 판단한다', () => {
  const now = 1_700_000_000_000;
  assert.equal(sessionNeedsRefresh({ expiresAt: now + REFRESH_WINDOW_MS + 1 }, now), false);
  assert.equal(sessionNeedsRefresh({ expiresAt: now + REFRESH_WINDOW_MS }, now), false);
  assert.equal(sessionNeedsRefresh({ expiresAt: now + REFRESH_WINDOW_MS - 1 }, now), true);
  assert.equal(sessionNeedsRefresh({ expiresAt: now - 1000 }, now), true);
});
