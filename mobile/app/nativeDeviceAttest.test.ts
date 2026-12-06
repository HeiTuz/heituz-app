import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

type MockBridge = {
  attest: (nonce: string, forceNewKey: boolean, cloudProjectNumber: string) => Promise<string>;
  resetKey: () => Promise<void>;
};

const envState: { platform: 'ios' | 'android'; hasBridge: boolean; bridge: MockBridge | null } = {
  platform: 'ios',
  hasBridge: false,
  bridge: null,
};

const rnUrl = 'data:text/javascript,' + encodeURIComponent(
  'export const Platform = { get OS() { return globalThis.__attestEnv.platform; } };',
);
const nitroUrl = 'data:text/javascript,' + encodeURIComponent(
  'export const NitroModules = { hasHybridObject(n) { return n === "HeiTuzDeviceAttest" && globalThis.__attestEnv.hasBridge; }, createHybridObject() { return globalThis.__attestEnv.bridge; } };',
);
const fetchUrl = 'data:text/javascript,' + encodeURIComponent('export async function fetch() { throw new Error("unexpected"); }');
const fsUrl = 'data:text/javascript,' + encodeURIComponent('export class Directory {} export class File { exists = false; } export const Paths = { document: "/tmp" };');
const engineUrl = 'data:text/javascript,' + encodeURIComponent('export async function cloudInputJpeg() { return ""; } export function writeEditMp4() { return ""; } export function writeEditPng() { return ""; }');

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'react-native') return { url: rnUrl, shortCircuit: true };
    if (specifier === 'react-native-nitro-modules') return { url: nitroUrl, shortCircuit: true };
    if (specifier === 'expo/fetch') return { url: fetchUrl, shortCircuit: true };
    if (specifier === 'expo-file-system') return { url: fsUrl, shortCircuit: true };
    if (specifier.endsWith('/photoEngine') || specifier === './photoEngine') return { url: engineUrl, shortCircuit: true };
    return next(specifier, context);
  },
});

Object.defineProperty(globalThis, '__DEV__', { configurable: true, value: false });
Object.defineProperty(globalThis, '__attestEnv', { configurable: true, get: () => envState });

const { clearDeviceAttestCache, ensureDeviceAttested } = await import('./nativeDeviceAttest');

test('네이티브 브리지가 없으면 undefined를 반환하고 서버 챌린지를 부르지 않는다', async () => {
  clearDeviceAttestCache();
  envState.hasBridge = false;
  envState.bridge = null;
  let challengeCalls = 0;
  const hash = await ensureDeviceAttested('tok-1', 'acct-1', {
    requestChallenge: async () => { challengeCalls += 1; throw new Error('unused'); },
  });
  assert.equal(hash, undefined);
  assert.equal(challengeCalls, 0);
});

test('iOS App Attest 증명과 계정별 메모리 캐시 만료를 처리한다', async () => {
  clearDeviceAttestCache();
  let nowMs = 1_700_000_000_000;
  const attestCalls: Array<{ nonce: string; forceNewKey: boolean; project: string }> = [];
  const verifyPayloads: Array<Record<string, unknown>> = [];
  const bridge: MockBridge = {
    async attest(nonce, forceNewKey, project) {
      attestCalls.push({ nonce, forceNewKey, project });
      return JSON.stringify({ keyId: 'ios-key-1', attestationObject: 'att-obj-1', deviceCheckToken: 'dc-1' });
    },
    async resetKey() {},
  };
  const deps = {
    bridge,
    platform: 'ios' as const,
    now: () => nowMs,
    requestChallenge: async (_token: string, platform: 'ios' | 'android') => ({
      challengeId: `ch-${attestCalls.length + 1}`,
      nonce: `nonce-${attestCalls.length + 1}`,
      platform,
      expiresAt: nowMs + 300_000,
    }),
    verifyAttestation: async (_token: string, body: Record<string, unknown>) => {
      verifyPayloads.push(body);
      return { deviceIdHash: `hash-${verifyPayloads.length}`, platform: 'ios' as const, environment: 'production' as const, attestedAt: nowMs, expiresAt: nowMs + 10_000_000 };
    },
  };
  assert.equal(await ensureDeviceAttested('tok-1', 'acct-1', deps), 'hash-1');
  assert.equal(await ensureDeviceAttested('tok-1', 'acct-1', deps), 'hash-1');
  assert.equal(attestCalls.length, 1);
  assert.equal(verifyPayloads[0].deviceCheckToken, 'dc-1');
  assert.equal(await ensureDeviceAttested('tok-2', 'acct-2', deps), 'hash-2');
  assert.equal(attestCalls.length, 2);
  nowMs += 6_500_000;
  assert.equal(await ensureDeviceAttested('tok-1', 'acct-1', deps), 'hash-3');
  assert.equal(attestCalls.length, 3);
  clearDeviceAttestCache('acct-1');
  assert.equal(await ensureDeviceAttested('tok-1', 'acct-1', deps), 'hash-4');
});

test('Android Play Integrity는 프로젝트 번호를 전달해 검증한다', async () => {
  clearDeviceAttestCache();
  let captured: { nonce: string; forceNewKey: boolean; project: string } | null = null;
  let verifyBody: Record<string, unknown> | null = null;
  const hash = await ensureDeviceAttested('tok-and', 'acct-and', {
    platform: 'android',
    cloudProjectNumber: '1234567890',
    bridge: {
      async attest(nonce, forceNewKey, project) {
        captured = { nonce, forceNewKey, project };
        return JSON.stringify({ keyId: 'play-key-1', integrityToken: 'play-tok-1' });
      },
      async resetKey() {},
    },
    requestChallenge: async () => ({ challengeId: 'ch-and', nonce: 'nonce-and', platform: 'android', expiresAt: 2_000_000_000_000 }),
    verifyAttestation: async (_token, body) => {
      verifyBody = body;
      return { deviceIdHash: 'and-hash-1', platform: 'android', environment: 'production', attestedAt: 1_000, expiresAt: 2_000_000_000_000 };
    },
  });
  assert.equal(hash, 'and-hash-1');
  assert.deepEqual(captured, { nonce: 'nonce-and', forceNewKey: false, project: '1234567890' });
  assert.deepEqual(verifyBody, { platform: 'android', challengeId: 'ch-and', keyId: 'play-key-1', integrityToken: 'play-tok-1' });
});

test('DEVICE_ATTEST_KEY_NOT_REGISTERED 발생 시 키를 초기화하고 새 챌린지로 1회 재시도한다', async () => {
  clearDeviceAttestCache();
  let resetCount = 0;
  const attempts: boolean[] = [];
  let verifyCount = 0;
  const hash = await ensureDeviceAttested('tok-1', 'acct-retry', {
    platform: 'ios',
    bridge: {
      async attest(_nonce, forceNewKey) {
        attempts.push(forceNewKey);
        return JSON.stringify({ keyId: forceNewKey ? 'new-key' : 'stale-key', attestationObject: 'att', assertion: forceNewKey ? undefined : 'old-assert' });
      },
      async resetKey() { resetCount += 1; },
    },
    requestChallenge: async () => ({ challengeId: `ch-${attempts.length + 1}`, nonce: `n-${attempts.length + 1}`, platform: 'ios', expiresAt: 9_999_999_999_999 }),
    verifyAttestation: async () => {
      verifyCount += 1;
      if (verifyCount === 1) throw new Error('DEVICE_ATTEST_KEY_NOT_REGISTERED');
      return { deviceIdHash: 'recovered-hash', platform: 'ios', environment: 'production', attestedAt: 1000, expiresAt: 9_999_999_999_999 };
    },
  });
  assert.equal(hash, 'recovered-hash');
  assert.equal(resetCount, 1);
  assert.deepEqual(attempts, [false, true]);
});

test('재시도에서도 키 등록 실패가 이어지면 무한 루프 없이 오류를 던진다', async () => {
  clearDeviceAttestCache();
  let resetCount = 0;
  await assert.rejects(
    () => ensureDeviceAttested('tok-1', 'acct-fail', {
      platform: 'ios',
      bridge: {
        async attest() { return JSON.stringify({ keyId: 'k1', attestationObject: 'a1' }); },
        async resetKey() { resetCount += 1; },
      },
      requestChallenge: async () => ({ challengeId: 'ch', nonce: 'n', platform: 'ios', expiresAt: 9_999_999_999_999 }),
      verifyAttestation: async () => { throw new Error('DEVICE_ATTEST_KEY_NOT_REGISTERED'); },
    }),
    /DEVICE_ATTEST_KEY_NOT_REGISTERED/,
  );
  assert.equal(resetCount, 1);
});

test('하드웨어 미지원(DEVICE_ATTEST_UNSUPPORTED)은 undefined를 반환하고 검증 거절 오류는 그대로 전파한다', async () => {
  clearDeviceAttestCache();
  const unsupported = await ensureDeviceAttested('tok-1', 'acct-u', {
    platform: 'ios',
    bridge: {
      async attest() { throw new Error('DEVICE_ATTEST_UNSUPPORTED'); },
      async resetKey() {},
    },
    requestChallenge: async () => ({ challengeId: 'ch', nonce: 'n', platform: 'ios', expiresAt: 9_999_999_999_999 }),
  });
  assert.equal(unsupported, undefined);

  await assert.rejects(
    () => ensureDeviceAttested('tok-1', 'acct-u', {
      platform: 'android',
      bridge: {
        async attest() { return JSON.stringify({ keyId: 'k', integrityToken: 'tok' }); },
        async resetKey() {},
      },
      requestChallenge: async () => ({ challengeId: 'ch', nonce: 'n', platform: 'android', expiresAt: 9_999_999_999_999 }),
      verifyAttestation: async () => { throw new Error('DEVICE_ATTEST_DEVICE_UNTRUSTED'); },
    }),
    /DEVICE_ATTEST_DEVICE_UNTRUSTED/,
  );
});

test('네이티브 증명 응답이 손상되거나 필수 필드가 없으면 DEVICE_ATTEST_PAYLOAD_INVALID를 던진다', async () => {
  clearDeviceAttestCache();
  for (const raw of ['not-json', '{}', JSON.stringify({ keyId: 'k1' })]) {
    await assert.rejects(
      () => ensureDeviceAttested('tok-1', 'acct-bad', {
        platform: 'android',
        bridge: { async attest() { return raw; }, async resetKey() {} },
        requestChallenge: async () => ({ challengeId: 'ch', nonce: 'n', platform: 'android', expiresAt: 9_999_999_999_999 }),
      }),
      /DEVICE_ATTEST_PAYLOAD_INVALID/,
    );
  }
});

test('NitroModules 기본 등록 경로를 통해서도 브리지를 해석한다', async () => {
  clearDeviceAttestCache();
  envState.platform = 'ios';
  envState.hasBridge = true;
  envState.bridge = {
    async attest() { return JSON.stringify({ keyId: 'nitro-k', attestationObject: 'nitro-att' }); },
    async resetKey() {},
  };
  const hash = await ensureDeviceAttested('tok-nitro', 'acct-nitro', {
    requestChallenge: async () => ({ challengeId: 'ch-n', nonce: 'n-n', platform: 'ios', expiresAt: 9_999_999_999_999 }),
    verifyAttestation: async () => ({ deviceIdHash: 'nitro-hash', platform: 'ios', environment: 'production', attestedAt: 1, expiresAt: 9_999_999_999_999 }),
  });
  assert.equal(hash, 'nitro-hash');
});
