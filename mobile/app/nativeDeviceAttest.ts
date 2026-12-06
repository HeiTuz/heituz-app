import { Platform } from 'react-native';
import { NitroModules, type HybridObject } from 'react-native-nitro-modules';
import { requestDeviceAttestChallenge, verifyDeviceAttestation } from './localCloud';

export interface DeviceAttestBridge extends HybridObject<{ android: 'c++'; ios: 'c++' }> {
  attest(nonce: string, forceNewKey: boolean, cloudProjectNumber: string): Promise<string>;
  resetKey(): Promise<void>;
}

export type DeviceAttestNativeClient = Pick<DeviceAttestBridge, 'attest' | 'resetKey'>;

export type DeviceAttestDeps = {
  bridge?: DeviceAttestNativeClient | null;
  platform?: 'ios' | 'android';
  cloudProjectNumber?: string;
  now?: () => number;
  requestChallenge?: (token: string, platform: 'ios' | 'android') => ReturnType<typeof requestDeviceAttestChallenge>;
  verifyAttestation?: typeof verifyDeviceAttestation;
};

type CachedAttestation = { deviceIdHash: string; expiresAt: number };
type ParsedNativeAttest = {
  keyId?: string;
  attestationObject?: string;
  assertion?: string;
  integrityToken?: string;
  deviceCheckToken?: string;
  clientData?: string;
};

const ATTEST_CACHE_MARGIN_MS = 3_600_000;
const attestCache = new Map<string, CachedAttestation>();

export function clearDeviceAttestCache(accountId?: string): void {
  if (accountId !== undefined) attestCache.delete(accountId);
  else attestCache.clear();
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseNativeAttestPayload(raw: string, platform: 'ios' | 'android'): ParsedNativeAttest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('DEVICE_ATTEST_PAYLOAD_INVALID');
  }
  const obj = asRecord(parsed);
  if (!obj) throw new Error('DEVICE_ATTEST_PAYLOAD_INVALID');
  const keyId = nonEmptyString(obj.keyId);
  const attestationObject = nonEmptyString(obj.attestationObject);
  const assertion = nonEmptyString(obj.assertion);
  const integrityToken = nonEmptyString(obj.integrityToken);
  const deviceCheckToken = nonEmptyString(obj.deviceCheckToken);
  const clientData = nonEmptyString(obj.clientData);
  const validProof = platform === 'ios'
    ? Boolean(keyId && (attestationObject || assertion))
    : Boolean(keyId && integrityToken);
  if (!validProof) throw new Error('DEVICE_ATTEST_PAYLOAD_INVALID');
  return {
    ...(keyId ? { keyId } : {}),
    ...(attestationObject ? { attestationObject } : {}),
    ...(assertion ? { assertion } : {}),
    ...(integrityToken ? { integrityToken } : {}),
    ...(deviceCheckToken ? { deviceCheckToken } : {}),
    ...(clientData ? { clientData } : {}),
  };
}

function resolveAttestBridge(deps?: DeviceAttestDeps): DeviceAttestNativeClient | null {
  if (deps && 'bridge' in deps) return deps.bridge ?? null;
  try {
    if (typeof NitroModules?.hasHybridObject !== 'function' || !NitroModules.hasHybridObject('HeiTuzDeviceAttest')) {
      return null;
    }
    return NitroModules.createHybridObject<DeviceAttestBridge>('HeiTuzDeviceAttest');
  } catch {
    return null;
  }
}

function hasAttestErrorCode(cause: unknown, code: string): boolean {
  if (!(cause instanceof Error)) return false;
  return cause.message.trim() === code || cause.message.includes(code);
}

async function runAttestCycle(
  token: string,
  platform: 'ios' | 'android',
  projectNumber: string,
  forceNewKey: boolean,
  bridge: DeviceAttestNativeClient,
  requestChallenge: NonNullable<DeviceAttestDeps['requestChallenge']>,
  verifyAttestation: NonNullable<DeviceAttestDeps['verifyAttestation']>,
) {
  const challenge = await requestChallenge(token, platform);
  const raw = await bridge.attest(challenge.nonce, forceNewKey, projectNumber);
  const payload = parseNativeAttestPayload(raw, platform);
  return verifyAttestation(token, { platform, challengeId: challenge.challengeId, ...payload });
}

function readCachedHash(accountId: string, nowMs: number): string | undefined {
  if (!accountId) return undefined;
  const cached = attestCache.get(accountId);
  if (!cached || !Number.isFinite(cached.expiresAt)) return undefined;
  return cached.expiresAt - nowMs > ATTEST_CACHE_MARGIN_MS ? cached.deviceIdHash : undefined;
}

/** 디바이스 증명(iOS App Attest / Android Play Integrity)을 수행하고 유효한 해시를 캐시해 반환한다. */
export async function ensureDeviceAttested(
  token: string,
  accountId: string,
  deps?: DeviceAttestDeps,
): Promise<string | undefined> {
  const now = deps?.now ?? Date.now;
  const cached = readCachedHash(accountId, now());
  if (cached) return cached;
  const bridge = resolveAttestBridge(deps);
  if (!bridge) return undefined;
  const platform = deps?.platform ?? (Platform.OS === 'ios' ? 'ios' : 'android');
  const projectNumber = deps?.cloudProjectNumber ?? process.env.EXPO_PUBLIC_HEITUZ_PLAY_PROJECT_NUMBER ?? '';
  const requestChallenge = deps?.requestChallenge ?? requestDeviceAttestChallenge;
  const verifyAttestation = deps?.verifyAttestation ?? verifyDeviceAttestation;
  try {
    const verified = await runAttestCycle(token, platform, projectNumber, false, bridge, requestChallenge, verifyAttestation);
    if (accountId) attestCache.set(accountId, { deviceIdHash: verified.deviceIdHash, expiresAt: verified.expiresAt });
    return verified.deviceIdHash;
  } catch (cause) {
    if (hasAttestErrorCode(cause, 'DEVICE_ATTEST_UNSUPPORTED')) return undefined;
    if (!hasAttestErrorCode(cause, 'DEVICE_ATTEST_KEY_NOT_REGISTERED')) throw cause;
    await bridge.resetKey();
    try {
      const retried = await runAttestCycle(token, platform, projectNumber, true, bridge, requestChallenge, verifyAttestation);
      if (accountId) attestCache.set(accountId, { deviceIdHash: retried.deviceIdHash, expiresAt: retried.expiresAt });
      return retried.deviceIdHash;
    } catch (retryError) {
      if (hasAttestErrorCode(retryError, 'DEVICE_ATTEST_UNSUPPORTED')) return undefined;
      throw retryError;
    }
  }
}
