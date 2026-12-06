import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import test from 'node:test';
import { formatCloudError } from './cloudFlowFormat';
import { validateEmailAuthInput } from './emailAuthValidation';
import { faceSheetOptions } from './faceSheet';
import { DEFAULT_PUBLIC_CLOUD_URL, legalUrlFor } from './legalUrl';

test('validateEmailAuthInput normalizes email and checks login/register rules', () => {
  const okReg = validateEmailAuthInput({
    mode: 'register',
    email: '  User@Example.COM ',
    password: 'password123',
    displayName: '  유저  ',
  });
  assert.deepEqual(okReg, { ok: true, email: 'user@example.com', password: 'password123', displayName: '유저' });

  assert.deepEqual(validateEmailAuthInput({ mode: 'login', email: 'bad', password: 'x' }), { ok: false, code: 'EMAIL_INVALID' });
  assert.deepEqual(validateEmailAuthInput({ mode: 'register', email: 'a@b.com', password: '123', displayName: 'A' }), { ok: false, code: 'PASSWORD_TOO_SHORT' });
  assert.deepEqual(validateEmailAuthInput({ mode: 'register', email: 'a@b.com', password: 'password123', displayName: '   ' }), { ok: false, code: 'DISPLAY_NAME_REQUIRED' });
});

test('formatCloudError maps member, daily-free, and device attestation codes', () => {
  const codes = [
    'AUTH_EMAIL_ALREADY_EXISTS',
    'AUTH_INVALID_CREDENTIALS',
    'CLOUD_ACCOUNT_SUSPENDED',
    'DEVICE_ATTESTATION_REQUIRED',
    'DEVICE_DAILY_LIMIT',
    'REPEAT_REFUND_BLOCKED',
    'GLOBAL_DAILY_LIMIT',
    'ALREADY_GRANTED_TODAY',
    'CLOUD_APPLE_UNSUPPORTED',
    'DEVICE_ATTEST_UNSUPPORTED',
    'STORE_PURCHASE_CANCELLED',
    'STORE_PURCHASE_PENDING',
    'STORE_BILLING_UNAVAILABLE',
    'STORE_PRODUCT_NOT_FOUND',
    'STORE_RECEIPT_INVALID',
  ];
  for (const code of codes) {
    const ko = formatCloudError(code, 'ko');
    const en = formatCloudError(code, 'en');
    assert.notEqual(ko, code);
    assert.notEqual(en, code);
    assert.ok(ko.length > 0 && en.length > 0);
  }
});

test('legalUrlFor builds ko/en URLs with public fallback when baseUrl is empty', () => {
  assert.equal(legalUrlFor('', 'privacy', 'ko'), `${DEFAULT_PUBLIC_CLOUD_URL}/legal/privacy?lang=ko`);
  assert.equal(legalUrlFor('https://example.com/', 'terms', 'ja'), 'https://example.com/legal/terms?lang=en');
  assert.equal(legalUrlFor('http://127.0.0.1:8231', 'account-deletion', 'en'), 'http://127.0.0.1:8231/legal/account-deletion?lang=en');
});

test('faceSheetOptions preserves m_* and f_* builds and omits build when null or undefined', () => {
  assert.deepEqual(
    faceSheetOptions({ beauty: 'natural', makeup: 'keep' }, 'strict', 'm_athletic'),
    { beauty: 'natural', makeup: 'keep', fidelity: 'strict', build: 'm_athletic' },
  );
  assert.deepEqual(
    faceSheetOptions({ beauty: 'original', makeup: 'remove' }, 'standard', 'f_slim'),
    { beauty: 'original', makeup: 'remove', fidelity: 'standard', build: 'f_slim' },
  );
  const omittedNull = faceSheetOptions({ beauty: 'pretty', makeup: 'add' }, 'strict', null);
  const omittedUndef = faceSheetOptions({ beauty: 'original', makeup: 'keep' });
  assert.deepEqual(omittedNull, { beauty: 'pretty', makeup: 'add', fidelity: 'strict' });
  assert.deepEqual(omittedUndef, { beauty: 'original', makeup: 'keep', fidelity: 'strict' });
  assert.equal('build' in omittedNull, false);
  assert.equal('build' in omittedUndef, false);
});

type AndroidManifestDoc = {
  manifest: {
    $: Record<string, string>;
    'uses-permission'?: Array<{ $: { 'android:name': string } }>;
    'uses-feature'?: Array<{ $: Record<string, string> }>;
    application: Array<{
      $: Record<string, string>;
      provider?: Array<{ $: Record<string, string> }>;
      activity?: Array<{
        $: Record<string, string>;
        'intent-filter'?: Array<{ data?: Array<{ $: Record<string, string> }> }>;
      }>;
    }>;
  };
};

type RetouchBridgePlugin = {
  applyAndroidAppBuildGradle: (content: string) => string;
  applyMainApplicationContent: (content: string) => string;
  applyAndroidProguardRules: (content: string) => string;
  applyAndroidManifest: (manifest: AndroidManifestDoc) => AndroidManifestDoc;
};

const req = createRequire(import.meta.url);
const retouchBridgePlugin: RetouchBridgePlugin = req('../engine-harness/plugins/withRetouchBridge.cjs');

test('withRetouchBridge Android build.gradle, MainApplication, ProGuard 규칙 변환이 멱등적이다', () => {
  const gradle = retouchBridgePlugin.applyAndroidAppBuildGradle('// base\n');
  assert.match(gradle, /androidx\.camera:camera-core:1\.4\.2/);
  assert.match(gradle, /modules\/retouch-bridge\/android\/jni\/CMakeLists\.txt/);
  assert.equal(retouchBridgePlugin.applyAndroidAppBuildGradle(gradle), gradle);

  const mainAppInput = [
    'override fun getPackages(): List<ReactPackage> =',
    '  PackageList(this).packages.apply {',
    '  }',
    'override fun onCreate() {',
    '  loadReactNative(this)',
    '}',
  ].join('\n');
  const mainApp = retouchBridgePlugin.applyMainApplicationContent(mainAppInput);
  assert.match(mainApp, /HeituzCameraPackage\(\)/);
  assert.match(mainApp, /HeituzCloudAuth\.init\(this\)/);
  assert.match(mainApp, /System\.loadLibrary\("heituz_native"\)/);
  assert.equal(retouchBridgePlugin.applyMainApplicationContent(mainApp), mainApp);
  assert.throws(() => retouchBridgePlugin.applyMainApplicationContent('class MainApplication'), /PackageList/);

  const proguard = retouchBridgePlugin.applyAndroidProguardRules('-keep class example.** { *; }\n');
  assert.match(proguard, /-keep class com\.heituz\.auth\.HeituzCloudAuth/);
  assert.equal(retouchBridgePlugin.applyAndroidProguardRules(proguard), proguard);
});

test('withRetouchBridge AndroidManifest 변환이 권한·FileProvider·auth-return 딥링크를 멱등 추가한다', () => {
  const manifest: AndroidManifestDoc = {
    manifest: {
      $: { 'xmlns:android': 'http://schemas.android.com/apk/res/android' },
      application: [{
        $: { 'android:name': '.MainApplication' },
        activity: [{ $: { 'android:name': '.MainActivity' } }],
      }],
    },
  };
  const first = retouchBridgePlugin.applyAndroidManifest(manifest);
  const perms = (first.manifest['uses-permission'] ?? []).map((item) => item.$['android:name']);
  assert.ok(perms.includes('android.permission.CAMERA'));
  assert.ok(perms.includes('android.permission.READ_MEDIA_IMAGES'));
  const app = first.manifest.application[0];
  assert.equal(app.$['android:fullBackupContent'], '@xml/heituz_full_backup_content');
  assert.ok((app.provider ?? []).some((p) => p.$['android:authorities'] === '${applicationId}.heituz.fileprovider'));
  const filters = app.activity?.[0]?.['intent-filter'] ?? [];
  assert.ok(filters.some((f) => (f.data ?? []).some((d) => d.$['android:scheme'] === 'heituz' && d.$['android:host'] === 'auth-return')));
  const snapshot = JSON.stringify(first);
  assert.equal(JSON.stringify(retouchBridgePlugin.applyAndroidManifest(first)), snapshot);
});

type SocialAuthState = {
  platform: 'ios' | 'android';
  hasBridge: boolean;
  bridge: { loginGoogle: (u: string) => Promise<string>; loginApple?: (u: string) => Promise<string> };
};

const socialState: SocialAuthState = {
  platform: 'ios',
  hasBridge: true,
  bridge: { loginGoogle: async () => '' },
};

function setupSocialHooks() {
  const rn = 'data:text/javascript,' + encodeURIComponent('export const Platform = { get OS() { return globalThis.__socialEnv.platform; } };');
  const nitro = 'data:text/javascript,' + encodeURIComponent('export const NitroModules = { hasHybridObject(n) { return n === "HeiTuzCloudAuth" && globalThis.__socialEnv.hasBridge; }, createHybridObject() { return globalThis.__socialEnv.bridge; } };');
  const fetch = 'data:text/javascript,' + encodeURIComponent('export async function fetch() { return new Response(JSON.stringify({ available: 50, consentCurrent: true }), { status: 200 }); }');
  const fs = 'data:text/javascript,' + encodeURIComponent('export class Directory {} export class File { exists = false; writeSync() {} moveSync() {} } export const Paths = { document: "/tmp" };');
  const eng = 'data:text/javascript,' + encodeURIComponent('export async function cloudInputJpeg() { return ""; } export function writeEditMp4() { return ""; } export function writeEditPng() { return ""; }');
  registerHooks({
    resolve(specifier, context, next) {
      if (specifier === 'react-native') return { url: rn, shortCircuit: true };
      if (specifier === 'react-native-nitro-modules') return { url: nitro, shortCircuit: true };
      if (specifier === 'expo/fetch') return { url: fetch, shortCircuit: true };
      if (specifier === 'expo-file-system') return { url: fs, shortCircuit: true };
      if (specifier.endsWith('/photoEngine') || specifier === './photoEngine') return { url: eng, shortCircuit: true };
      return next(specifier, context);
    },
  });
  Object.defineProperty(globalThis, '__DEV__', { configurable: true, value: false });
  Object.defineProperty(globalThis, '__socialEnv', { configurable: true, get: () => socialState });
}

test('loginLocal은 플랫폼과 브리지 지원 여부에 따라 apple·google 네이티브 로그인을 분기한다', async (t) => {
  setupSocialHooks();
  const prevRemote = process.env.EXPO_PUBLIC_HEITUZ_CLOUD_URL;
  process.env.EXPO_PUBLIC_HEITUZ_CLOUD_URL = 'https://cloud.example.test';
  t.after(() => { process.env.EXPO_PUBLIC_HEITUZ_CLOUD_URL = prevRemote; });
  const { loginLocal } = await import('./localCloud');
  const validPayload = JSON.stringify({
    token: 'tok-social',
    accountId: '123e4567-e89b-12d3-a456-426614174000',
    expiresAt: Date.now() + 86_400_000,
    email: 'a@example.com',
  });
  const calls: string[] = [];
  socialState.platform = 'android';
  socialState.bridge = { loginGoogle: async (url) => { calls.push(`google:${url}`); return validPayload; } };
  await assert.rejects(() => loginLocal(undefined, 'apple'), /CLOUD_APPLE_UNSUPPORTED/);
  const gSession = await loginLocal(undefined, 'google');
  assert.equal(gSession.available, 50);

  socialState.platform = 'ios';
  await assert.rejects(() => loginLocal(undefined, 'apple'), /CLOUD_APPLE_UNSUPPORTED/);
  socialState.bridge.loginApple = async (url) => { calls.push(`apple:${url}`); return validPayload; };
  const aSession = await loginLocal(undefined, 'apple');
  assert.equal(aSession.accountId, '123e4567-e89b-12d3-a456-426614174000');
  assert.deepEqual(calls, ['google:https://cloud.example.test', 'apple:https://cloud.example.test']);
});
