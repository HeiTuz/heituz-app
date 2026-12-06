import { CloudError } from './errors.js';
import {
  createDetailedIdTokenVerifier,
  createIdTokenVerifier,
  oidcJson,
  verifyIdToken,
  type OidcConfig,
  type OidcProvider,
  type VerifiedIdToken,
} from './oidcVerify.js';

export {
  createDetailedIdTokenVerifier,
  createIdTokenVerifier,
  oidcJson,
  verifyIdToken,
  type OidcConfig,
  type OidcProvider,
  type VerifiedIdToken,
};

export const APPLE_ISSUER = 'https://appleid.apple.com';
export const APPLE_AUTH_URL = 'https://appleid.apple.com/auth/authorize';
export const APPLE_TOKEN_URL = 'https://appleid.apple.com/auth/token';
export const APPLE_JWKS_URL = 'https://appleid.apple.com/auth/keys';

export function parseAudienceList(raw: string | undefined): string[] {
  if (!raw) return [];
  const unique = new Set<string>();
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (trimmed) unique.add(trimmed);
  }
  return [...unique];
}

export interface GoogleOidcOptions {
  readonly allowedAudiences?: readonly string[];
  readonly fetchImpl?: typeof fetch;
}

/** 클라이언트 ID는 사람 등록 뒤 주입한다. 등록/로그인/네트워크 호출은 여기서 하지 않는다. */
export function googleOidcConfig(
  clientId: string,
  sessionTtlMs: number,
  clientSecret?: string,
  options: GoogleOidcOptions = {},
): OidcConfig {
  if (!clientId.trim() || !Number.isSafeInteger(sessionTtlMs) || sessionTtlMs <= 0) {
    throw new CloudError('CLOUD_CONFIG_REQUIRED', 503);
  }
  const audiences = (options.allowedAudiences ?? []).map(v => v.trim()).filter(Boolean);
  return {
    provider: 'google',
    clientId,
    ...(audiences.length ? { allowedAudiences: audiences } : {}),
    ...(clientSecret ? { clientSecret } : {}),
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    sessionTtlMs,
    issuer: 'https://accounts.google.com',
    authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    jwksUrl: 'https://www.googleapis.com/oauth2/v3/certs',
  };
}

export interface AppleOidcOptions {
  readonly clientSecret?: string;
  readonly fetchImpl?: typeof fetch;
  readonly issuer?: string;
  readonly jwksUrl?: string;
}

export function appleOidcConfig(
  clientIds: string | readonly string[],
  sessionTtlMs = 30 * 86400_000,
  options: AppleOidcOptions = {},
): OidcConfig {
  const list = (typeof clientIds === 'string' ? parseAudienceList(clientIds) : clientIds.map(v => v.trim()).filter(Boolean));
  const [primary, ...rest] = list;
  if (!primary || !Number.isSafeInteger(sessionTtlMs) || sessionTtlMs <= 0) {
    throw new CloudError('CLOUD_CONFIG_REQUIRED', 503);
  }
  return {
    provider: 'apple',
    clientId: primary,
    ...(rest.length ? { allowedAudiences: rest } : {}),
    ...(options.clientSecret ? { clientSecret: options.clientSecret } : {}),
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    sessionTtlMs,
    issuer: options.issuer ?? APPLE_ISSUER,
    authorizationUrl: APPLE_AUTH_URL,
    tokenUrl: APPLE_TOKEN_URL,
    jwksUrl: options.jwksUrl ?? APPLE_JWKS_URL,
  };
}

function isOidcConfig(value: OidcConfig | string | readonly string[]): value is OidcConfig {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function createAppleIdTokenVerifier(
  configOrClientIds: OidcConfig | string | readonly string[],
  now: () => number = Date.now,
  fetchImpl?: typeof fetch,
) {
  if (isOidcConfig(configOrClientIds)) {
    if (configOrClientIds.provider && configOrClientIds.provider !== 'apple') {
      throw new CloudError('CLOUD_CONFIG_REQUIRED', 503);
    }
    return createDetailedIdTokenVerifier({ ...configOrClientIds, provider: 'apple' }, now, fetchImpl);
  }
  const config = appleOidcConfig(configOrClientIds, 30 * 86400_000, fetchImpl ? { fetchImpl } : {});
  return createDetailedIdTokenVerifier(config, now, fetchImpl);
}

export interface VerifyNativeIdTokenInput {
  readonly provider: OidcProvider;
  readonly idToken: string;
  readonly nonce?: string;
}

export async function verifyNativeIdToken(
  input: VerifyNativeIdTokenInput,
  config: OidcConfig,
  now: () => number = Date.now,
  fetchImpl?: typeof fetch,
): Promise<VerifiedIdToken> {
  if (config.provider && config.provider !== input.provider) {
    throw new CloudError('OIDC_CLAIMS_INVALID', 401);
  }
  const verifyDetailed = input.provider === 'apple'
    ? createAppleIdTokenVerifier(config, now, fetchImpl)
    : createDetailedIdTokenVerifier(config, now, fetchImpl);
  return verifyDetailed(input.idToken, input.nonce);
}
