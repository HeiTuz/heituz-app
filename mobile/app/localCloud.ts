import { fetch as expoFetch } from 'expo/fetch';
import { Platform } from 'react-native';
import { NitroModules, type HybridObject } from 'react-native-nitro-modules';
import { BETA_CONSENT_VERSION } from '../../shared/cloud/consentVersion';
import type { CloudImageInput, CloudJobInput, CloudJobView, CloudQuote } from '../../shared/cloud/jobs';
import type { CloudTemplatedImageInput } from '../../shared/cloud/enrollment';
import type { PresetBestRanking, PresetFeedMetrics } from '../../shared/preset/feedTypes';
import type { CloudReceipt } from './firstFlow';
import { cloudInputJpeg, writeEditMp4, writeEditPng } from './photoEngine';
import { buildQuickAnimateInput, isMp4 } from './quickAnimateLogic';
import { clearCloudSession, forgetLocalLogin, readCloudSession, rememberedLocalLogin, writeCloudSession } from './cloudFaceJournal';
import { formatCloudError } from './cloudFlowFormat';
import { parseNativeAuthPayload, resolveCloudConfig, sessionNeedsRefresh, type StoredCloudSession } from './cloudSessionStore';

export { formatCloudError };

export type SocialAuthMethod = 'google' | 'apple';

interface CloudAuthBridge extends HybridObject<{ android: 'c++'; ios: 'c++' }> {
  loginGoogle(cloudBaseUrl: string): Promise<string>;
  loginApple?(cloudBaseUrl: string): Promise<string>;
}

export type CloudSession = {
  token: string;
  available: number;
  accountId: string;
  email?: string;
  displayName?: string;
  role?: 'member' | 'beta' | 'admin';
};

export type RemoteMemberProfile = {
  accountId: string;
  email: string | null;
  displayName: string;
  role: 'member' | 'beta' | 'admin';
  status: 'active' | 'suspended' | 'deleted';
  providers: ReadonlyArray<'email' | 'google' | 'apple'>;
  marketingAgreed: boolean;
  createdAt: number;
  updatedAt: number;
  lastLoginAt: number;
  lastPlatform: 'ios' | 'android' | 'desktop' | null;
};

// Expo/Metro 빌드 시점 인라인을 위해 환경 변수는 정적 속성 접근으로 읽는다.
const localUrl = process.env.EXPO_PUBLIC_HEITUZ_LOCAL_CLOUD_URL;
const remoteUrl = process.env.EXPO_PUBLIC_HEITUZ_CLOUD_URL;
const cloudConfig = resolveCloudConfig(localUrl, remoteUrl, __DEV__);

export const isLocalFixtureCloud = cloudConfig.isLocalFixtureCloud;
export const isRemoteCloud = cloudConfig.isRemoteCloud;
export const cloudBaseUrl = cloudConfig.cloudBaseUrl;
export const localCloudEnabled = cloudConfig.localCloudEnabled;

export { legalUrlFor, type LegalPageKind } from './legalUrl';

async function request(
  path: string,
  token?: string,
  body?: unknown,
  method = body === undefined ? 'GET' : 'POST',
  timeoutMs?: number,
  extraHeaders?: Record<string, string>,
) {
  if (!localCloudEnabled) throw new Error('CLOUD_DISABLED');
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs ?? (isRemoteCloud ? 30_000 : 15_000));
  try {
    const response = await expoFetch(cloudBaseUrl + path, {
      method, signal: abort.signal, redirect: 'error',
      headers: {
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...extraHeaders,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) {
      const reason = await response.json().catch(() => ({}));
      throw new Error(typeof reason.code === 'string' ? reason.code : (isRemoteCloud ? 'CLOUD_HTTP_' : '로컬 서버 응답 ') + response.status);
    }
    return response;
  } catch (error) {
    if (abort.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
      throw new Error('CLOUD_TIMEOUT');
    }
    throw error;
  } finally { clearTimeout(timer); }
}
export async function deleteLocal(path: '/v1/account' | '/v1/enrollment', token: string) {
  return (await request(path, token, undefined, 'DELETE')).json();
}
export async function localJson<T>(path: string, token?: string, body?: unknown): Promise<T> {
  return (await request(path, token, body)).json();
}

export async function submitLocalReport(token: string, input: { reason: string; jobId?: string; detail?: string }) {
  return localJson<{ reportId: string; status: string; createdAt: number }>('/v1/reports', token, input);
}

export async function fetchStoreCatalog() {
  return localJson<{ products: ReadonlyArray<{ id: string; kind: 'subscription' | 'pack'; tier?: string; credits: number; priceKrw: number; priceUsdCents: number }> }>('/v1/store/catalog');
}

export async function fetchStoreSubscription(token: string) {
  return localJson<{ subscription: { store: 'app_store' | 'play'; tier: 'starter' | 'plus' | 'pro'; status: string; expiresAt: number } | null; balance: { available: number } }>('/v1/store/subscription', token);
}

export async function verifyStorePurchase(token: string, body: { store: 'app_store' | 'play'; productId: string; transactionId: string; receiptData: string }) {
  return localJson<{ replayed: boolean; balance: { available: number } }>('/v1/store/verify', token, body);
}

export async function restoreStorePurchases(token: string, body: { store: 'app_store' | 'play'; receipts: ReadonlyArray<{ productId: string; transactionId: string; receiptData: string }> }) {
  return localJson<{ restoredCount: number; newlyGrantedCount: number; balance: { available: number } }>('/v1/store/restore', token, body);
}

async function completeEmailAuth(
  path: '/v1/auth/register' | '/v1/auth/login',
  body: Record<string, unknown>,
): Promise<CloudSession> {
  const clientPlatform = Platform.OS === 'ios' ? 'ios' : 'android';
  const res = await localJson<{ token: string; expiresAt: number; accountId: string; member: RemoteMemberProfile }>(
    path, undefined, { ...body, platform: clientPlatform },
  );
  const available = await ensureWalletAndConsent(res.token, clientPlatform);
  if (isRemoteCloud) {
    writeCloudSession({ token: res.token, accountId: res.accountId, expiresAt: res.expiresAt, ...(res.member.email ? { email: res.member.email } : {}) });
  }
  return {
    token: res.token, available, accountId: res.accountId, displayName: res.member.displayName, role: res.member.role,
    ...(res.member.email ? { email: res.member.email } : {}),
  };
}

export function registerWithEmail(input: { email: string; password: string; displayName: string; marketingAgreed?: boolean }): Promise<CloudSession> {
  return completeEmailAuth('/v1/auth/register', input);
}

export function loginWithEmail(input: { email: string; password: string }): Promise<CloudSession> {
  return completeEmailAuth('/v1/auth/login', input);
}

export async function fetchMyProfile(token: string) {
  return localJson<{ member: RemoteMemberProfile; balance: { available: number } }>('/v1/me', token);
}

export async function updateMyProfile(token: string, patch: { displayName?: string; marketingAgreed?: boolean }) {
  return (await request('/v1/me', token, patch, 'PATCH')).json() as Promise<{ member: RemoteMemberProfile }>;
}

export async function changeMyPassword(token: string, input: { currentPassword: string; newPassword: string }) {
  return localJson<{ changed: true }>('/v1/me/password', token, input);
}

export async function claimDailyFree(token: string, deviceIdHash?: string) {
  const extra = deviceIdHash ? { 'x-device-id-hash': deviceIdHash } : undefined;
  return (await request('/v1/wallet/daily-free', token, {}, 'POST', undefined, extra)).json() as Promise<{
    granted: true; replayed: boolean; kstDate: string; expiresAt: number; amount: number; balance: { available: number };
  }>;
}

export async function requestDeviceAttestChallenge(token: string, platform: 'ios' | 'android' = Platform.OS === 'ios' ? 'ios' : 'android') {
  return localJson<{ challengeId: string; nonce: string; platform: 'ios' | 'android'; expiresAt: number }>('/v1/device/attest/challenge', token, { platform });
}

export async function verifyDeviceAttestation(token: string, body: {
  platform: 'ios' | 'android'; challengeId: string; keyId?: string; attestationObject?: string;
  assertion?: string; integrityToken?: string; deviceCheckToken?: string; clientData?: string;
}) {
  return localJson<{ deviceIdHash: string; platform: 'ios' | 'android'; environment: 'production' | 'sandbox'; attestedAt: number; expiresAt: number }>('/v1/device/attest/verify', token, body);
}

export async function fetchDeviceAttestStatus(token: string, deviceIdHash: string) {
  return localJson<{ attested: boolean; deviceIdHash: string; expiresAt?: number }>('/v1/device/attest/status?deviceIdHash=' + encodeURIComponent(deviceIdHash), token);
}

async function ensureWalletAndConsent(token: string, clientPlatform: 'ios' | 'android'): Promise<number> {
  let wallet = await localJson<{ available: number; consentCurrent: boolean }>('/v1/wallet', token);
  if (!wallet.consentCurrent) {
    await localJson('/v1/consents', token, {
      version: BETA_CONSENT_VERSION,
      ageConfirmed: true,
      platform: clientPlatform,
    });
    wallet = await localJson<{ available: number; consentCurrent: boolean }>('/v1/wallet', token);
  }
  return wallet.available;
}

export async function restoreRemoteSession(): Promise<CloudSession | null> {
  if (!isRemoteCloud) return null;
  const saved = readCloudSession();
  if (!saved) return null;
  const clientPlatform = Platform.OS === 'ios' ? 'ios' : 'android';
  let current: StoredCloudSession = saved;
  try {
    if (sessionNeedsRefresh(current)) {
      const refreshed = await localJson<{ token: string; expiresAt: number }>('/v1/session/refresh', current.token, {});
      current = { ...current, token: refreshed.token, expiresAt: refreshed.expiresAt };
      writeCloudSession(current);
    }
    const available = await ensureWalletAndConsent(current.token, clientPlatform);
    return { token: current.token, available, accountId: current.accountId, ...(current.email ? { email: current.email } : {}) };
  } catch (error) {
    if (error instanceof Error && error.message === 'CLOUD_SESSION_REQUIRED') {
      clearCloudSession();
      forgetLocalLogin();
      return null;
    }
    throw error;
  }
}

function hasCloudAuthBridge(): boolean {
  try {
    return typeof NitroModules?.hasHybridObject === 'function' && NitroModules.hasHybridObject('HeiTuzCloudAuth');
  } catch {
    return false;
  }
}

async function invokeNativeSocialLogin(method: SocialAuthMethod): Promise<string> {
  if (method === 'apple' && Platform.OS !== 'ios') {
    throw new Error('CLOUD_APPLE_UNSUPPORTED');
  }
  if (!hasCloudAuthBridge()) {
    throw new Error(method === 'apple' ? 'CLOUD_APPLE_UNSUPPORTED' : 'CLOUD_GOOGLE_UNSUPPORTED');
  }
  const bridge = NitroModules.createHybridObject<CloudAuthBridge>('HeiTuzCloudAuth');
  if (method === 'apple') {
    if (typeof bridge.loginApple !== 'function') throw new Error('CLOUD_APPLE_UNSUPPORTED');
    return bridge.loginApple(cloudBaseUrl);
  }
  return bridge.loginGoogle(cloudBaseUrl);
}

async function loginRemote(method: SocialAuthMethod = 'google'): Promise<CloudSession> {
  const raw = await invokeNativeSocialLogin(method);
  const stored = parseNativeAuthPayload(raw);
  writeCloudSession(stored);
  const clientPlatform = Platform.OS === 'ios' ? 'ios' : 'android';
  const available = await ensureWalletAndConsent(stored.token, clientPlatform);
  return { token: stored.token, available, accountId: stored.accountId, ...(stored.email ? { email: stored.email } : {}) };
}

async function loginFixture(restoreOwner?: string): Promise<CloudSession> {
  const clientPlatform = Platform.OS === 'ios' ? 'ios' : 'android';
  const { nonce, providerNonce } = await localJson<{ nonce: string; providerNonce: string }>('/v1/auth/native/challenge', undefined, { provider: 'google', platform: clientPlatform });
  const identity = await localJson<{ idToken: string; version: string }>('/__local/identity?nonce=' + encodeURIComponent(providerNonce));
  const { token, session } = await localJson<{ token: string; session: { accountId: string } }>('/v1/auth/native', undefined, {
    provider: 'google', idToken: identity.idToken, nonce, platform: clientPlatform,
  });
  if (restoreOwner && restoreOwner !== session.accountId) throw new Error('시험 계정이 바뀌었어요. 다시 로그인해 주세요.');
  if (!restoreOwner) await localJson('/v1/consents', token, { version: identity.version, ageConfirmed: true, platform: clientPlatform });
  const { available, consentCurrent } = await localJson<{ available: number; consentCurrent: boolean }>('/v1/wallet', token);
  if (restoreOwner && !consentCurrent) throw new Error('시험 계정 동의를 다시 확인해 주세요.');
  return { token, available, accountId: session.accountId };
}

export async function loginLocal(restoreOwner?: string, method: SocialAuthMethod = 'google'): Promise<CloudSession> {
  if (isRemoteCloud) {
    if (restoreOwner) {
      const restored = await restoreRemoteSession();
      if (!restored) throw new Error('CLOUD_SESSION_REQUIRED');
      return restored;
    }
    return loginRemote(method);
  }
  return loginFixture(restoreOwner);
}

export async function restoreCloudSession(): Promise<CloudSession | null> {
  if (isRemoteCloud) return restoreRemoteSession();
  if (isLocalFixtureCloud) {
    const owner = rememberedLocalLogin();
    return owner ? loginFixture(owner) : null;
  }
  return null;
}

export async function logoutCloud(token?: string): Promise<void> {
  if (isRemoteCloud) {
    const activeToken = token ?? readCloudSession()?.token;
    if (activeToken) {
      await request('/v1/session', activeToken, undefined, 'DELETE').catch(() => undefined);
    }
    clearCloudSession();
  }
  forgetLocalLogin();
}

export async function fetchPresetStats() {
  return localJson<{ ranking?: PresetBestRanking; stats?: Record<string, PresetFeedMetrics> }>('/v1/presets/stats');
}

export async function quoteLocal(token: string, prompt: string, ratio: string, path: string, presetId?: string) {
  const b64 = await cloudInputJpeg(path);
  const input: CloudImageInput = { kind: 'image', modelId: 'seedream-5-5', prompt, size: 'fal:' + ratio + ':1.5K',
    quality: 'high', format: 'png', ...(presetId ? { presetId } : {}), images: [{ b64 }] };
  return quoteInput(token, input);
}
export async function quoteInput(token: string, input: CloudJobInput | CloudTemplatedImageInput) {
  const { quote, balance } = await localJson<{ quote: CloudQuote; balance: { available: number } }>('/v1/quotes', token, input);
  return { input, quote, before: balance.available, attempt: 'sim-' + quote.quoteId };
}
export async function quoteQuickAnimate(token: string, path: string) {
  return quoteInput(token, buildQuickAnimateInput(await cloudInputJpeg(path)));
}
export type LocalQuote = Awaited<ReturnType<typeof quoteInput>>;
export class LocalJobEnded extends Error {}
export async function submitLocal(token: string, selected: LocalQuote) {
  return localJson<CloudJobView>('/v1/jobs', token, { input: selected.input, quoteId: selected.quote.quoteId,
    skipTrial: true, clientAttemptId: selected.attempt });
}
export const getLocalJob = (token: string, id: string) => localJson<CloudJobView>('/v1/jobs/' + encodeURIComponent(id), token);
export async function findLocalAttempt(token: string, attempt: string) {
  try { return await localJson<CloudJobView>('/v1/jobs?clientAttemptId=' + encodeURIComponent(attempt), token); }
  catch (error) { if (error instanceof Error && error.message === 'CLOUD_JOB_NOT_FOUND') return null; throw error; }
}
export async function readLocalBalance(token: string) { return (await localJson<{ available: number }>('/v1/wallet', token)).available; }
export async function generateLocal(token: string, selected: LocalQuote) {
  const { quote, before } = selected;
  let job = await submitLocal(token, selected);
  const deadline = Date.now() + (isRemoteCloud ? 120_000 : 45_000);
  const pollInterval = isRemoteCloud ? 1_000 : 400;
  while (!job.resultReady) {
    if (job.state === 'failed' || job.state === 'canceled') throw new LocalJobEnded(job.code ?? 'CLOUD_JOB_ENDED');
    if (Date.now() >= deadline) throw new Error('CLOUD_JOB_RECHECK');
    await new Promise<void>((resolve) => setTimeout(resolve, pollInterval));
    job = await getLocalJob(token, job.id);
  }
  if (job.settlement !== 'committed' || job.chargedCredits === null) throw new Error('CLOUD_SETTLEMENT_UNCONFIRMED');
  const balance = await localJson<{ available: number }>('/v1/wallet', token);
  const path = await downloadLocalPng(token, job.id);
  const receipt: CloudReceipt = { jobId: job.id, quoteId: quote.quoteId, quotedCredits: quote.chargeCredits,
    chargedCredits: job.chargedCredits, balanceBefore: before, balanceAfter: balance.available };
  return { receipt, path };
}

export async function downloadLocalPng(token: string, id: string) {
  const result = await request('/v1/jobs/' + encodeURIComponent(id) + '/result', token);
  const bytes = new Uint8Array(await result.arrayBuffer());
  if (result.headers.get('content-type')?.split(';')[0] !== 'image/png' ||
      ![137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value)) throw new Error('CLOUD_RESULT_IMAGE_UNREADABLE');
  return writeEditPng(bytes);
}

export async function downloadLocalMp4(token: string, id: string) {
  const result = await request('/v1/jobs/' + encodeURIComponent(id) + '/result', token, undefined, 'GET', 90_000);
  const bytes = new Uint8Array(await result.arrayBuffer());
  if (!isMp4(bytes)) throw new Error('CLOUD_RESULT_VIDEO_UNREADABLE');
  return writeEditMp4(bytes);
}

type QuickMeta = { quoteId: string; quotedCredits: number; before: number | null };

async function finishQuickJob(token: string, start: CloudJobView, meta: QuickMeta) {
  let job = start;
  const deadline = Date.now() + 240_000;
  while (!job.resultReady) {
    if (job.state === 'failed' || job.state === 'canceled') throw new LocalJobEnded(job.code ?? 'CLOUD_JOB_ENDED');
    if (Date.now() >= deadline) throw new Error('CLOUD_JOB_RECHECK');
    await new Promise<void>((resolve) => setTimeout(resolve, 2_000));
    job = await getLocalJob(token, job.id);
  }
  if (job.settlement !== 'committed' || job.chargedCredits === null) throw new Error('CLOUD_SETTLEMENT_UNCONFIRMED');
  const after = await readLocalBalance(token);
  const videoPath = await downloadLocalMp4(token, job.id);
  const receipt: CloudReceipt = { jobId: job.id, quoteId: meta.quoteId, quotedCredits: meta.quotedCredits,
    chargedCredits: job.chargedCredits, balanceBefore: meta.before ?? after + job.chargedCredits, balanceAfter: after };
  return { receipt, videoPath };
}

/** 같은 clientAttemptId로 이미 만든 작업이 있으면 다시 제출하지 않고 이어받는다. */
export async function generateQuickAnimate(token: string, selected: LocalQuote) {
  const job = (await findLocalAttempt(token, selected.attempt)) ?? await submitLocal(token, selected);
  return finishQuickJob(token, job, { quoteId: selected.quote.quoteId, quotedCredits: selected.quote.chargeCredits, before: selected.before });
}

/** 앱을 다시 열었을 때: 이미 제출한 작업이 서버에 있으면 이어받고, 없으면 null이다. 새로 제출하지 않는다. */
export async function resumeQuickAnimate(token: string, attempt: string) {
  const job = await findLocalAttempt(token, attempt);
  if (!job) return null;
  return finishQuickJob(token, job, { quoteId: job.id, quotedCredits: job.chargeCredits, before: null });
}
