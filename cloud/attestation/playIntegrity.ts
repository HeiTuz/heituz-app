import { createHash, createSign } from 'node:crypto';
import { z } from 'zod';
import type { PlayServiceAccount } from '../billing/playVerifier.js';
import { CloudError } from '../errors.js';
import { fromDeviceCheckBits, type DeviceAttestationVerifier, type DeviceCheckBits } from './types.js';

export interface PlayIntegrityConfig {
  readonly packageName: string;
  readonly serviceAccount: PlayServiceAccount;
  readonly maxTokenAgeMs?: number | undefined;
  readonly allowBasicIntegrity?: boolean | undefined;
  readonly now?: (() => number) | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
}

const PLAY_INTEGRITY_SCOPE = 'https://www.googleapis.com/auth/playintegrity';
const DEFAULT_MAX_TOKEN_AGE_MS = 5 * 60_000;

const tokenPayloadSchema = z.object({
  requestDetails: z.object({
    requestPackageName: z.string(),
    timestampMillis: z.coerce.number(),
    nonce: z.string(),
  }),
  appIntegrity: z.object({
    appRecognitionVerdict: z.string(),
  }),
  deviceIntegrity: z.object({
    deviceRecognitionVerdict: z.array(z.string()).default([]),
  }),
  deviceRecall: z.object({
    values: z.object({
      bitFirst: z.boolean().optional(),
      bitSecond: z.boolean().optional(),
    }).optional(),
  }).optional(),
});

const decodeResponseSchema = z.object({
  tokenPayloadExternal: tokenPayloadSchema,
});

function createPlayJwt(account: PlayServiceAccount, nowMs: number): string {
  const iat = Math.floor(nowMs / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const claims = Buffer.from(JSON.stringify({
    iss: account.client_email,
    scope: PLAY_INTEGRITY_SCOPE,
    aud: account.token_uri,
    iat,
    exp: iat + 3600,
  })).toString('base64url');
  const unsigned = `${header}.${claims}`;
  const signer = createSign('RSA-SHA256');
  signer.update(unsigned);
  return `${unsigned}.${signer.sign(account.private_key).toString('base64url')}`;
}

function createIntegrityTokenProvider(account: PlayServiceAccount, now: () => number, fetchImpl: typeof fetch) {
  let cached: { token: string; expiresAt: number } | null = null;
  return async (): Promise<string> => {
    if (cached && cached.expiresAt - 60_000 > now()) return cached.token;
    const body = new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: createPlayJwt(account, now()),
    }).toString();
    const res = await fetchImpl(account.token_uri, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
    });
    if (!res.ok) throw new CloudError('DEVICE_PLAY_AUTH_FAILED', 502);
    const parsed = z.object({ access_token: z.string().min(1), expires_in: z.number().positive() }).parse(await res.json());
    cached = { token: parsed.access_token, expiresAt: now() + parsed.expires_in * 1000 };
    return cached.token;
  };
}

function validatePlayVerdict(
  payload: z.infer<typeof tokenPayloadSchema>,
  packageName: string,
  challenge: string,
  keyId: string,
  nowMs: number,
  maxTokenAgeMs: number,
  allowBasicIntegrity: boolean,
): DeviceCheckBits | undefined {
  if (payload.requestDetails.requestPackageName !== packageName) {
    throw new CloudError('DEVICE_ATTEST_PACKAGE_MISMATCH', 403);
  }
  const boundNonce = createHash('sha256').update(`${challenge}:${keyId}`).digest('base64url');
  if (payload.requestDetails.nonce !== challenge && payload.requestDetails.nonce !== boundNonce) {
    throw new CloudError('DEVICE_ATTEST_NONCE_MISMATCH', 403);
  }
  if (Math.abs(nowMs - payload.requestDetails.timestampMillis) > maxTokenAgeMs) {
    throw new CloudError('DEVICE_ATTEST_TOKEN_EXPIRED', 403);
  }
  if (payload.appIntegrity.appRecognitionVerdict !== 'PLAY_RECOGNIZED') {
    throw new CloudError('DEVICE_ATTEST_APP_UNRECOGNIZED', 403);
  }
  const verdicts = new Set(payload.deviceIntegrity.deviceRecognitionVerdict);
  const trusted = verdicts.has('MEETS_DEVICE_INTEGRITY')
    || verdicts.has('MEETS_STRONG_INTEGRITY')
    || (allowBasicIntegrity && verdicts.has('MEETS_BASIC_INTEGRITY'));
  if (!trusted) throw new CloudError('DEVICE_ATTEST_DEVICE_UNTRUSTED', 403);
  const recall = payload.deviceRecall?.values;
  return recall ? fromDeviceCheckBits({ bit0: Boolean(recall.bitFirst), bit1: Boolean(recall.bitSecond) }) : undefined;
}

export function createPlayIntegrityVerifier(config: PlayIntegrityConfig): DeviceAttestationVerifier {
  const now = config.now ?? Date.now;
  const fetchImpl = config.fetchImpl ?? fetch;
  const maxTokenAgeMs = config.maxTokenAgeMs ?? DEFAULT_MAX_TOKEN_AGE_MS;
  const allowBasicIntegrity = Boolean(config.allowBasicIntegrity);
  const getToken = createIntegrityTokenProvider(config.serviceAccount, now, fetchImpl);

  return {
    async verify(input) {
      if (input.platform !== 'android') throw new CloudError('DEVICE_ATTEST_PLATFORM_MISMATCH', 400);
      if (!input.integrityToken || !input.keyId || input.keyId.length < 8) {
        throw new CloudError('DEVICE_ATTEST_PAYLOAD_INVALID', 400);
      }
      const accessToken = await getToken();
      const url = `https://playintegrity.googleapis.com/v1/${encodeURIComponent(config.packageName)}:decodeIntegrityToken`;
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ integrity_token: input.integrityToken }),
      });
      if (!res.ok) throw new CloudError('DEVICE_ATTEST_PROVIDER_ERROR', 502);
      const { tokenPayloadExternal } = decodeResponseSchema.parse(await res.json());
      const bits = validatePlayVerdict(
        tokenPayloadExternal, config.packageName, input.challenge, input.keyId, now(), maxTokenAgeMs, allowBasicIntegrity,
      );
      return { platform: 'android', deviceKey: input.keyId, environment: 'production', ...(bits ? { bits } : {}) };
    },
  };
}
