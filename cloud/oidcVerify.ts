import { createPublicKey, verify } from 'node:crypto';
import { z } from 'zod';
import { CloudError } from './errors.js';

export type OidcProvider = 'google' | 'apple';

export interface OidcConfig {
  readonly provider?: OidcProvider;
  readonly clientId: string;
  readonly allowedAudiences?: readonly string[];
  readonly issuer: string;
  readonly authorizationUrl: string;
  readonly tokenUrl: string;
  readonly jwksUrl: string;
  /** Google 데스크톱 클라이언트는 PKCE를 써도 토큰 교환에 이 값을 요구한다. 서버에만 둔다. */
  readonly clientSecret?: string;
  readonly sessionTtlMs: number;
  readonly fetchImpl?: typeof fetch;
}

export interface VerifiedIdToken {
  readonly sub: string;
  readonly email?: string;
  readonly issuer: string;
  readonly aud: string | readonly string[];
}

const rsaKeySchema = z.object({
  kty: z.literal('RSA'),
  kid: z.string(),
  n: z.string(),
  e: z.string(),
  use: z.literal('sig').optional(),
  alg: z.literal('RS256').optional(),
});
type RsaJwk = z.infer<typeof rsaKeySchema>;
type KeyLookup = (kid: string) => Promise<RsaJwk | undefined>;

const jwksSchema = z.object({ keys: z.array(z.unknown()) });
const headerSchema = z.object({ alg: z.literal('RS256'), kid: z.string().min(1) });
const claimsSchema = z.object({
  iss: z.string(),
  sub: z.string().min(1),
  aud: z.union([z.string(), z.array(z.string())]),
  exp: z.number(),
  iat: z.number(),
  nonce: z.string().optional(),
  azp: z.string().optional(),
  email: z.string().optional(),
  nbf: z.number().optional(),
});

const JWKS_TTL_MS = 60_000;
const GOOGLE_ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];

export async function oidcJson(url: string, init: RequestInit = {}, fetchImpl: typeof fetch = fetch): Promise<unknown> {
  const response = await fetchImpl(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new CloudError('OIDC_UPSTREAM_REJECTED', 502);
  try { return await response.json(); } catch { throw new CloudError('OIDC_UPSTREAM_REJECTED', 502); }
}

function parseJwtSegment(part: string): unknown {
  try {
    return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
  } catch {
    throw new CloudError('OIDC_TOKEN_INVALID', 401);
  }
}

function findRsaKey(keys: readonly unknown[], kid: string): RsaJwk | undefined {
  for (const candidate of keys) {
    const parsed = rsaKeySchema.safeParse(candidate);
    if (parsed.success && parsed.data.kid === kid) return parsed.data;
  }
  return undefined;
}

function createJwksKeyLookup(jwksUrl: string, now: () => number, fetchImpl: typeof fetch): KeyLookup {
  let cached: { keys: readonly unknown[]; expiresAt: number } | undefined;
  let inflight: Promise<readonly unknown[]> | undefined;
  let nextMissRefreshAt = -Infinity;
  const refresh = () => {
    inflight ??= oidcJson(jwksUrl, {}, fetchImpl).then(raw => {
      const jwks = jwksSchema.safeParse(raw);
      if (!jwks.success) throw new CloudError('OIDC_UPSTREAM_REJECTED', 502);
      cached = { keys: jwks.data.keys, expiresAt: now() + JWKS_TTL_MS };
      return jwks.data.keys;
    }).finally(() => { inflight = undefined; });
    return inflight;
  };
  return async (kid: string) => {
    const fresh = cached && cached.expiresAt > now() ? cached : undefined;
    const keys = fresh?.keys ?? await refresh();
    const found = findRsaKey(keys, kid);
    if (found || !fresh) return found;
    if (now() < nextMissRefreshAt) return undefined;
    nextMissRefreshAt = now() + 5_000;
    return findRsaKey(await refresh(), kid);
  };
}

function issuerMatches(config: OidcConfig, iss: string): boolean {
  if (config.provider === 'apple') return iss === config.issuer;
  // Google의 두 공식 표기만 동치다. 가짜/다른 IdP는 설정한 issuer와 정확히 일치해야 한다.
  if (config.provider === 'google' || GOOGLE_ISSUERS.includes(config.issuer)) {
    return GOOGLE_ISSUERS.includes(iss);
  }
  return iss === config.issuer;
}

function audienceMatches(config: OidcConfig, audiences: readonly string[], azp: string | undefined): boolean {
  const allowed = new Set([config.clientId, ...(config.allowedAudiences ?? [])].filter(Boolean));
  if (!audiences.some(aud => allowed.has(aud))) return false;
  if (azp !== undefined && !allowed.has(azp)) return false;
  if (audiences.length > 1 && (azp === undefined || !allowed.has(azp))) return false;
  return true;
}

export async function verifyIdToken(
  token: string,
  expectedNonce: string | undefined,
  config: OidcConfig,
  nowMs: number,
  keyOf: KeyLookup,
): Promise<VerifiedIdToken> {
  const parts = token.split('.');
  const [headerPart, payloadPart, signature] = parts;
  if (parts.length !== 3 || !headerPart || !payloadPart || !signature) throw new CloudError('OIDC_TOKEN_INVALID', 401);
  const header = headerSchema.safeParse(parseJwtSegment(headerPart));
  if (!header.success) throw new CloudError('OIDC_TOKEN_INVALID', 401);
  const key = await keyOf(header.data.kid);
  if (!key || !verify('RSA-SHA256', Buffer.from(`${headerPart}.${payloadPart}`),
    createPublicKey({ key, format: 'jwk' }), Buffer.from(signature, 'base64url'))) {
    throw new CloudError('OIDC_SIGNATURE_INVALID', 401);
  }
  const parsedClaims = claimsSchema.safeParse(parseJwtSegment(payloadPart));
  if (!parsedClaims.success) throw new CloudError('OIDC_CLAIMS_INVALID', 401);
  const claims = parsedClaims.data;
  const audiences = typeof claims.aud === 'string' ? [claims.aud] : claims.aud;
  const nowSec = nowMs / 1000;
  if (!issuerMatches(config, claims.iss) || !audienceMatches(config, audiences, claims.azp)
    || (expectedNonce !== undefined && claims.nonce !== expectedNonce)
    || (claims.nbf !== undefined && claims.nbf > nowSec + 60)
    || claims.exp <= nowSec || claims.iat > nowSec + 60 || claims.exp <= claims.iat) {
    throw new CloudError('OIDC_CLAIMS_INVALID', 401);
  }
  return {
    sub: claims.sub,
    ...(claims.email !== undefined ? { email: claims.email } : {}),
    issuer: config.issuer,
    aud: claims.aud,
  };
}

export function createDetailedIdTokenVerifier(config: OidcConfig, now: () => number, fetchImpl?: typeof fetch) {
  const keyOf = createJwksKeyLookup(config.jwksUrl, now, fetchImpl ?? config.fetchImpl ?? fetch);
  return (token: string, nonce?: string) => verifyIdToken(token, nonce, config, now(), keyOf);
}

/** 인증 서비스별 캐시다. 기한 내 알려진 kid는 재조회하지 않고 회전된 kid만 한 번 갱신한다. */
export function createIdTokenVerifier(config: OidcConfig, now: () => number, fetchImpl?: typeof fetch) {
  const verifyDetailed = createDetailedIdTokenVerifier(config, now, fetchImpl);
  return async (token: string, nonce: string) => (await verifyDetailed(token, nonce)).sub;
}
