import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type express from 'express';
import { z } from 'zod';
import { ENROLLMENT_ATTEMPTS_LIMIT, ENROLLMENT_SHEETS_LIMIT } from '../shared/cloud/enrollment.js';
import { bearer } from './app.js';
import {
  attestChallengeRequestSchema,
  attestPlatformSchema,
  attestVerifyRequestSchema,
  deviceCheckBitsSchema,
  type AttestPlatform,
  type DeviceAttestationVerifier,
  type DeviceCheckBits,
} from './attestation/types.js';
import type { CloudAuth } from './auth.js';
import { STORE_PURCHASE_SCOPE } from './billing/mobileIap.js';
import { CloudError } from './errors.js';
import type { CloudStore } from './store.js';

export const DEVICE_ATTEST_CHALLENGE_SCOPE = 'device-attest-challenge';
export const DEVICE_ATTEST_KEY_SCOPE = 'device-attest-key';
export const DEVICE_DAILY_FREE_SCOPE = 'device-daily-free';
export const DEVICE_ENROLLMENT_SCOPE = 'device-enrollment';

export const DEFAULT_CHALLENGE_TTL_MS = 5 * 60_000;
export const DEFAULT_ATTESTATION_TTL_MS = 24 * 60 * 60_000;
export const DEFAULT_REPEAT_REFUND_THRESHOLD = 2;

const challengeRecordSchema = z.object({
  challengeId: z.string().min(1),
  nonce: z.string().min(1),
  accountId: z.string().min(1),
  platform: attestPlatformSchema,
  createdAt: z.number(),
  expiresAt: z.number(),
  consumedAt: z.number().nullable(),
}).strict();

const deviceKeyRecordSchema = z.object({
  deviceIdHash: z.string().regex(/^[0-9a-f]{64}$/),
  platform: attestPlatformSchema,
  publicKeyPem: z.string().min(1).nullable(),
  signCount: z.number().int().nonnegative().nullable(),
  environment: z.enum(['production', 'sandbox']),
  bits: deviceCheckBitsSchema,
  lastAccountId: z.string().min(1),
  attestedAt: z.number(),
  expiresAt: z.number(),
}).strict();

const deviceDailyFreeRecordSchema = z.object({
  deviceIdHash: z.string(),
  kstDate: z.string(),
  accountId: z.string(),
  grantedAt: z.number(),
}).strict();

const deviceEnrollmentRecordSchema = z.object({
  deviceIdHash: z.string(),
  sheetsUsed: z.number().int().nonnegative(),
  attemptsUsed: z.number().int().nonnegative(),
  updatedAt: z.number(),
}).strict();

const refundStatusSchema = z.object({ status: z.string() });

export function hashDeviceId(platform: AttestPlatform, deviceKey: string, pepper = ''): string {
  return createHash('sha256').update(`${pepper}:${platform}:${deviceKey}`).digest('hex');
}

export function isDeviceAttestedInStore(
  store: CloudStore,
  deviceIdHash: string,
  nowMs = Date.now(),
  accountId?: string,
): boolean {
  const rec = store.get(DEVICE_ATTEST_KEY_SCOPE, deviceIdHash, deviceKeyRecordSchema);
  return Boolean(rec && rec.expiresAt > nowMs && (!accountId || rec.lastAccountId === accountId));
}

export function hasDeviceUsedDailyFree(store: CloudStore, deviceIdHash: string, kstDate: string, accountId: string): boolean {
  const rec = store.get(DEVICE_DAILY_FREE_SCOPE, `${deviceIdHash}:${kstDate}`, deviceDailyFreeRecordSchema);
  return Boolean(rec && rec.accountId !== accountId);
}

export function markDeviceDailyFreeUsed(
  store: CloudStore,
  deviceIdHash: string,
  kstDate: string,
  accountId: string,
  nowMs: number,
): void {
  store.put(DEVICE_DAILY_FREE_SCOPE, `${deviceIdHash}:${kstDate}`, { deviceIdHash, kstDate, accountId, grantedAt: nowMs });
  const keyRec = store.get(DEVICE_ATTEST_KEY_SCOPE, deviceIdHash, deviceKeyRecordSchema);
  if (keyRec && !keyRec.bits.dailyFreeUsed) {
    store.put(DEVICE_ATTEST_KEY_SCOPE, deviceIdHash, { ...keyRec, bits: { ...keyRec.bits, dailyFreeUsed: true } });
  }
}

export function recordDeviceEnrollmentUse(
  store: CloudStore,
  deviceIdHash: string,
  delta: { readonly sheets?: number; readonly attempts?: number } = { sheets: 1, attempts: 1 },
  nowMs = Date.now(),
): DeviceCheckBits {
  return store.transaction(() => {
    const prev = store.get(DEVICE_ENROLLMENT_SCOPE, deviceIdHash, deviceEnrollmentRecordSchema)
      ?? { deviceIdHash, sheetsUsed: 0, attemptsUsed: 0, updatedAt: nowMs };
    const sheetsUsed = prev.sheetsUsed + (delta.sheets ?? 0);
    const attemptsUsed = prev.attemptsUsed + (delta.attempts ?? 0);
    store.put(DEVICE_ENROLLMENT_SCOPE, deviceIdHash, { deviceIdHash, sheetsUsed, attemptsUsed, updatedAt: nowMs });
    const exhausted = sheetsUsed >= ENROLLMENT_SHEETS_LIMIT || attemptsUsed >= ENROLLMENT_ATTEMPTS_LIMIT;
    const keyRec = store.get(DEVICE_ATTEST_KEY_SCOPE, deviceIdHash, deviceKeyRecordSchema);
    const nextBits: DeviceCheckBits = {
      dailyFreeUsed: keyRec?.bits.dailyFreeUsed ?? false,
      enrollmentExhausted: Boolean(keyRec?.bits.enrollmentExhausted || exhausted),
    };
    if (keyRec) store.put(DEVICE_ATTEST_KEY_SCOPE, deviceIdHash, { ...keyRec, bits: nextBits });
    return nextBits;
  });
}

export function isDeviceEnrollmentExhausted(store: CloudStore, deviceIdHash: string): boolean {
  const usage = store.get(DEVICE_ENROLLMENT_SCOPE, deviceIdHash, deviceEnrollmentRecordSchema);
  if (usage && (usage.sheetsUsed >= ENROLLMENT_SHEETS_LIMIT || usage.attemptsUsed >= ENROLLMENT_ATTEMPTS_LIMIT)) return true;
  const keyRec = store.get(DEVICE_ATTEST_KEY_SCOPE, deviceIdHash, deviceKeyRecordSchema);
  return Boolean(keyRec?.bits.enrollmentExhausted);
}

/** D-반복환불: 스토어 구매 및 웹 플랜 결제의 환불 건수를 합산한다. */
export function countAccountRefunds(store: CloudStore, accountId: string): number {
  const storeRefunds = store.listWhere(STORE_PURCHASE_SCOPE, 'accountId', [accountId], refundStatusSchema)
    .filter(row => row.status === 'refunded').length;
  const planRefunds = store.listWhere('plan-payment', 'accountId', [accountId], refundStatusSchema)
    .filter(row => row.status === 'refunded').length;
  return storeRefunds + planRefunds;
}

export interface DeviceAttestationServiceConfig {
  readonly store: CloudStore;
  readonly verifier: DeviceAttestationVerifier;
  readonly pepper?: string | undefined;
  readonly challengeTtlMs?: number | undefined;
  readonly attestationTtlMs?: number | undefined;
  readonly now?: (() => number) | undefined;
}

function consumeChallenge(
  store: CloudStore,
  accountId: string,
  platform: AttestPlatform,
  challengeId: string,
  nowMs: number,
) {
  return store.transaction(() => {
    const rec = store.get(DEVICE_ATTEST_CHALLENGE_SCOPE, challengeId, challengeRecordSchema);
    if (!rec) throw new CloudError('DEVICE_ATTEST_CHALLENGE_NOT_FOUND', 404);
    if (rec.accountId !== accountId || rec.platform !== platform) throw new CloudError('DEVICE_ATTEST_CHALLENGE_MISMATCH', 403);
    if (rec.consumedAt !== null) throw new CloudError('DEVICE_ATTEST_CHALLENGE_USED', 409);
    if (rec.expiresAt <= nowMs) throw new CloudError('DEVICE_ATTEST_CHALLENGE_EXPIRED', 410);
    store.put(DEVICE_ATTEST_CHALLENGE_SCOPE, challengeId, { ...rec, consumedAt: nowMs });
    return rec;
  });
}

function persistVerifiedAttestation(
  store: CloudStore,
  accountId: string,
  deviceIdHash: string,
  isAssertion: boolean,
  verified: Awaited<ReturnType<DeviceAttestationVerifier['verify']>>,
  attestationTtlMs: number,
  now: () => number,
) {
  return store.transaction(() => {
    const at = now();
    const prev = store.get(DEVICE_ATTEST_KEY_SCOPE, deviceIdHash, deviceKeyRecordSchema);
    if (isAssertion && verified.signCount !== undefined && typeof prev?.signCount === 'number' && verified.signCount <= prev.signCount) {
      throw new CloudError('DEVICE_ATTEST_REPLAY_DETECTED', 409);
    }
    const bits: DeviceCheckBits = {
      dailyFreeUsed: Boolean(prev?.bits.dailyFreeUsed || verified.bits?.dailyFreeUsed),
      enrollmentExhausted: Boolean(prev?.bits.enrollmentExhausted || verified.bits?.enrollmentExhausted),
    };
    const expiresAt = at + attestationTtlMs;
    store.put(DEVICE_ATTEST_KEY_SCOPE, deviceIdHash, {
      deviceIdHash,
      platform: verified.platform,
      publicKeyPem: verified.publicKeyPem ?? prev?.publicKeyPem ?? null,
      signCount: verified.signCount ?? prev?.signCount ?? null,
      environment: verified.environment,
      bits,
      lastAccountId: accountId,
      attestedAt: at,
      expiresAt,
    });
    return { deviceIdHash, platform: verified.platform, environment: verified.environment, attestedAt: at, expiresAt, bits };
  });
}

async function verifyDeviceAttestation(
  config: DeviceAttestationServiceConfig,
  accountId: string,
  rawInput: unknown,
  pepper: string,
  attestationTtlMs: number,
  now: () => number,
) {
  const parsed = attestVerifyRequestSchema.parse(rawInput);
  const challenge = consumeChallenge(config.store, accountId, parsed.platform, parsed.challengeId, now());
  const lookupHash = parsed.keyId ? hashDeviceId(parsed.platform, parsed.keyId, pepper) : undefined;
  const existing = lookupHash ? config.store.get(DEVICE_ATTEST_KEY_SCOPE, lookupHash, deviceKeyRecordSchema) : undefined;
  const verified = await config.verifier.verify({
    platform: parsed.platform,
    challenge: challenge.nonce,
    accountId,
    keyId: parsed.keyId,
    attestationObject: parsed.attestationObject,
    assertion: parsed.assertion,
    integrityToken: parsed.integrityToken,
    deviceCheckToken: parsed.deviceCheckToken,
    clientData: parsed.clientData,
    existingPublicKeyPem: existing?.publicKeyPem ?? undefined,
    previousSignCount: existing?.signCount ?? undefined,
  });
  const deviceIdHash = hashDeviceId(verified.platform, verified.deviceKey, pepper);
  return persistVerifiedAttestation(config.store, accountId, deviceIdHash, Boolean(parsed.assertion), verified, attestationTtlMs, now);
}

export function createDeviceAttestationService(config: DeviceAttestationServiceConfig) {
  const now = config.now ?? Date.now;
  const pepper = config.pepper ?? '';
  const challengeTtlMs = config.challengeTtlMs ?? DEFAULT_CHALLENGE_TTL_MS;
  const attestationTtlMs = config.attestationTtlMs ?? DEFAULT_ATTESTATION_TTL_MS;

  return {
    issueChallenge(accountId: string, rawInput: unknown) {
      const { platform } = attestChallengeRequestSchema.parse(rawInput);
      const createdAt = now();
      config.store.removeExpired(DEVICE_ATTEST_CHALLENGE_SCOPE, createdAt);
      const challengeId = randomUUID();
      const nonce = randomBytes(32).toString('base64url');
      const expiresAt = createdAt + challengeTtlMs;
      config.store.insert(DEVICE_ATTEST_CHALLENGE_SCOPE, challengeId, {
        challengeId, nonce, accountId, platform, createdAt, expiresAt, consumedAt: null,
      });
      return { challengeId, nonce, platform, expiresAt };
    },
    verifyAttestation(accountId: string, rawInput: unknown) {
      return verifyDeviceAttestation(config, accountId, rawInput, pepper, attestationTtlMs, now);
    },
    status(deviceIdHash: string, accountId?: string) {
      const rec = config.store.get(DEVICE_ATTEST_KEY_SCOPE, deviceIdHash, deviceKeyRecordSchema);
      if (!rec || (accountId && rec.lastAccountId !== accountId)) {
        return { attested: false as const, deviceIdHash };
      }
      const attested = rec.expiresAt > now();
      return { attested, deviceIdHash, platform: rec.platform, expiresAt: rec.expiresAt, bits: rec.bits };
    },
  };
}
export type DeviceAttestationService = ReturnType<typeof createDeviceAttestationService>;

export function mountDeviceAttestationRoutes(
  app: express.Express,
  auth: CloudAuth,
  service: DeviceAttestationService,
): void {
  const account = (req: express.Request) => auth.account(bearer(req.headers.authorization));

  app.post('/v1/device/attest/challenge', (req, res) => {
    res.json(service.issueChallenge(account(req), req.body));
  });

  app.post('/v1/device/attest/verify', async (req, res) => {
    res.json(await service.verifyAttestation(account(req), req.body));
  });

  app.get('/v1/device/attest/status', (req, res) => {
    const accountId = account(req);
    const raw = req.header('x-device-id-hash') ?? req.query.deviceIdHash;
    const deviceIdHash = z.string().regex(/^[0-9a-f]{64}$/).parse(raw);
    res.json(service.status(deviceIdHash, accountId));
  });
}
