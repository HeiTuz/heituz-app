import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  authFinishSchema,
  authNativeSchema,
  authProviderSchema,
  authStartSchema,
  clientPlatformSchema,
  type ClientPlatform,
} from '../shared/cloud/auth.js';
import { applyTombstoneOnAccountCreate, deleteAccount, type DeleteAccountOptions } from './accountDeletion.js';
import { getMemberProfile, upsertSocialMember } from './members.js';
import { assertAccountNotSuspended } from './reports.js';
import type { CloudStore } from './store.js';
import { CloudError } from './errors.js';
import {
  createDetailedIdTokenVerifier,
  oidcJson,
  type OidcConfig,
  type OidcProvider,
} from './oidc.js';

export const DEFAULT_MOBILE_SESSION_TTL_MS = 30 * 86400_000;

export interface CloudAuthOptions {
  readonly appleConfig?: OidcConfig;
  readonly allowedRedirectPrefixes?: readonly string[];
  readonly mobileSessionTtlMs?: number;
  readonly fetchImpl?: typeof fetch;
  readonly adminEmails?: ReadonlySet<string>;
}

const flowSchema = authStartSchema.extend({
  nonce: z.string(),
  expiresAt: z.number(),
  provider: authProviderSchema.optional(),
  platform: clientPlatformSchema.optional(),
});
const sessionSchema = z.object({
  accountId: z.string(),
  expiresAt: z.number(),
  platform: clientPlatformSchema.optional(),
});
const secret = () => randomBytes(32).toString('base64url');
const hash = (value: string) => createHash('sha256').update(value).digest('base64url');

function isAllowedPrefixMatch(redirect: URL, rawPrefix: string): boolean {
  const prefix = rawPrefix.trim();
  if (!prefix) return false;
  if (prefix.endsWith('://')) {
    const scheme = prefix.slice(0, -2).toLowerCase();
    return scheme !== 'http:' && scheme !== 'https:' && redirect.protocol === scheme && redirect.href.startsWith(scheme + '//');
  }
  let parsed: URL;
  try {
    parsed = new URL(prefix);
  } catch {
    return false;
  }
  if (parsed.username || parsed.password || parsed.hash) return false;
  if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && !parsed.host) return false;
  if (redirect.protocol !== parsed.protocol || redirect.host !== parsed.host) return false;
  if (redirect.href === parsed.href) return true;
  const path = parsed.pathname;
  const samePath = redirect.pathname === path || (path.endsWith('/') && redirect.pathname.startsWith(path));
  if (!samePath) return false;
  if (parsed.search) return redirect.search === parsed.search || redirect.search.startsWith(`${parsed.search}&`);
  return redirect.href.startsWith(`${parsed.href}?`) || (path.endsWith('/') && redirect.href.startsWith(parsed.href));
}

function isAllowedRedirect(redirectUri: string, prefixes: readonly string[]): boolean {
  const redirect = new URL(redirectUri);
  if (redirect.username || redirect.password || redirect.hash) return false;
  const loopback = redirect.protocol === 'http:' && redirect.hostname === '127.0.0.1' && Boolean(redirect.port)
    && redirect.pathname === '/callback' && !redirect.search;
  if (loopback) return true;
  return prefixes.some(prefix => isAllowedPrefixMatch(redirect, prefix));
}

class CloudAuthService {
  private readonly verifiers = new Map<OidcProvider, ReturnType<typeof createDetailedIdTokenVerifier>>();
  private readonly allowedRedirectPrefixes: readonly string[];
  private readonly mobileSessionTtlMs: number;
  private readonly appleConfig: OidcConfig | undefined;
  private readonly fetchImpl: typeof fetch | undefined;
  private readonly adminEmails: ReadonlySet<string> | undefined;

  constructor(
    private readonly store: CloudStore,
    private readonly config: OidcConfig,
    private readonly now: () => number,
    private readonly betaAccounts?: ReadonlySet<string>,
    options: CloudAuthOptions = {},
  ) {
    const mobileTtl = options.mobileSessionTtlMs ?? DEFAULT_MOBILE_SESSION_TTL_MS;
    if (!Number.isSafeInteger(mobileTtl) || mobileTtl <= 0) throw new CloudError('CLOUD_CONFIG_REQUIRED', 503);
    this.mobileSessionTtlMs = mobileTtl;
    this.appleConfig = options.appleConfig;
    this.allowedRedirectPrefixes = (options.allowedRedirectPrefixes ?? []).map(v => v.trim()).filter(Boolean);
    this.fetchImpl = options.fetchImpl;
    this.adminEmails = options.adminEmails;
    this.verifiers.set('google', createDetailedIdTokenVerifier(config, now, options.fetchImpl ?? config.fetchImpl));
    if (options.appleConfig) {
      this.verifiers.set('apple', createDetailedIdTokenVerifier(
        { ...options.appleConfig, provider: 'apple' },
        now,
        options.fetchImpl ?? options.appleConfig.fetchImpl,
      ));
    }
  }

  private providerConfig(provider: OidcProvider): OidcConfig {
    if (provider === 'google') return this.config;
    if (!this.appleConfig) throw new CloudError('CLOUD_CONFIG_REQUIRED', 503);
    return this.appleConfig;
  }

  private verifierFor(provider: OidcProvider) {
    const verifier = this.verifiers.get(provider);
    if (!verifier) throw new CloudError('CLOUD_CONFIG_REQUIRED', 503);
    return verifier;
  }

  private ttlForPlatform(platform: ClientPlatform): number {
    return platform === 'desktop' ? this.config.sessionTtlMs : this.mobileSessionTtlMs;
  }

  private issueSession(
    issuer: string,
    subject: string,
    platform: ClientPlatform,
    provider: OidcProvider,
    email?: string | null,
  ) {
    return this.store.transaction(() => {
      this.store.removeExpired('device-session', this.now());
      const identity = JSON.stringify([issuer, subject]);
      const existingAccountId = this.store.get('identity', identity, z.string());
      const accountId = existingAccountId ?? randomUUID();
      this.store.put('identity', identity, accountId);
      if (!existingAccountId) applyTombstoneOnAccountCreate(this.store, accountId, issuer, subject, this.now());
      assertAccountNotSuspended(this.store, accountId);
      upsertSocialMember(this.store, {
        accountId,
        provider,
        email: email ?? null,
        platform,
        ...(this.adminEmails ? { adminEmails: this.adminEmails } : {}),
      }, this.now());
      const token = secret(), expiresAt = this.now() + this.ttlForPlatform(platform);
      this.store.insert('device-session', hash(token), { accountId, expiresAt, platform });
      return { accountId, token, expiresAt, platform };
    });
  }

  issueDirectSession(accountId: string, platform: ClientPlatform) {
    return this.store.transaction(() => {
      this.store.removeExpired('device-session', this.now());
      assertAccountNotSuspended(this.store, accountId);
      const token = secret(), expiresAt = this.now() + this.ttlForPlatform(platform);
      this.store.insert('device-session', hash(token), { accountId, expiresAt, platform });
      return { accountId, token, expiresAt, platform };
    });
  }

  start(raw: unknown) {
    const input = authStartSchema.parse(raw);
    if (!isAllowedRedirect(input.redirectUri, this.allowedRedirectPrefixes)) {
      throw new CloudError('OIDC_LOOPBACK_REQUIRED', 400);
    }
    const provider: OidcProvider = input.provider ?? 'google';
    const providerConfig = this.providerConfig(provider);
    if (provider === 'apple' && !providerConfig.clientSecret) throw new CloudError('CLOUD_CONFIG_REQUIRED', 503);
    this.store.removeExpired('auth-flow', this.now());
    this.store.removeExpired('device-session', this.now());
    const state = secret(), nonce = secret(), url = new URL(providerConfig.authorizationUrl);
    this.store.insert('auth-flow', hash(state), {
      ...input, provider, platform: input.platform ?? 'desktop', nonce, expiresAt: this.now() + 300_000,
    });
    url.search = new URLSearchParams({
      client_id: providerConfig.clientId, redirect_uri: input.redirectUri,
      response_type: 'code', scope: 'openid', state, nonce,
      code_challenge: input.codeChallenge, code_challenge_method: 'S256',
    }).toString();
    return { authorizationUrl: url.href, state };
  }

  async finish(raw: unknown) {
    const input = authFinishSchema.parse(raw);
    const flow = this.store.transaction(() => {
      const value = this.store.get('auth-flow', hash(input.state), flowSchema);
      if (!value || value.expiresAt <= this.now() || hash(input.codeVerifier) !== value.codeChallenge) {
        throw new CloudError('OIDC_FLOW_INVALID', 401);
      }
      this.store.remove('auth-flow', hash(input.state));
      return value;
    });
    const provider: OidcProvider = flow.provider ?? 'google';
    const providerConfig = this.providerConfig(provider);
    // 코드 교환은 처리 전 거절이 증명되지 않는 한 재전송하지 않는다. 새 로그인만 가능하다.
    const tokens = z.object({ id_token: z.string() }).parse(await oidcJson(providerConfig.tokenUrl, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code', client_id: providerConfig.clientId,
        ...(providerConfig.clientSecret ? { client_secret: providerConfig.clientSecret } : {}),
        code: input.code, code_verifier: input.codeVerifier, redirect_uri: flow.redirectUri,
      }).toString(),
    }, this.fetchImpl ?? providerConfig.fetchImpl));
    const verified = await this.verifierFor(provider)(tokens.id_token, flow.nonce);
    const { accountId, token, expiresAt } = this.issueSession(
      providerConfig.issuer, verified.sub, flow.platform ?? 'desktop', provider, verified.email,
    );
    return { accountId, token, expiresAt };
  }

  startNative(raw: unknown) {
    const { provider, platform } = z.object({ provider: authProviderSchema, platform: clientPlatformSchema }).strict().parse(raw);
    this.providerConfig(provider);
    const nonce = secret(), expiresAt = this.now() + 300_000;
    const providerNonce = provider === 'apple' ? createHash('sha256').update(nonce).digest('hex') : nonce;
    this.store.removeExpired('native-challenge', this.now());
    this.store.insert('native-challenge', hash(nonce), { provider, platform, expiresAt, providerNonce });
    return { nonce, providerNonce, expiresAt };
  }

  async finishNative(raw: unknown) {
    const input = authNativeSchema.parse(raw);
    const providerConfig = this.providerConfig(input.provider);
    const key = hash(input.nonce ?? '');
    const schema = z.object({ provider: authProviderSchema, platform: clientPlatformSchema, expiresAt: z.number(), providerNonce: z.string() });
    const readChallenge = () => {
      const row = this.store.get('native-challenge', key, schema);
      if (!row || row.expiresAt <= this.now() || row.provider !== input.provider || row.platform !== input.platform) {
        throw new CloudError('OIDC_FLOW_INVALID', 401);
      }
      return row;
    };
    const verified = await this.verifierFor(input.provider)(input.idToken, readChallenge().providerNonce);
    const issued = this.store.transaction(() => {
      readChallenge();
      this.store.remove('native-challenge', key);
      return this.issueSession(providerConfig.issuer, verified.sub, input.platform, input.provider, verified.email);
    });
    return {
      token: issued.token,
      expiresAt: issued.expiresAt,
      session: {
        accountId: issued.accountId,
        email: verified.email ?? null,
        platform: issued.platform,
        ...this.creditAccess(issued.accountId),
      },
    };
  }

  refresh(token: string) {
    return this.store.transaction(() => {
      this.store.removeExpired('device-session', this.now());
      const oldHash = hash(token);
      const existing = this.store.get('device-session', oldHash, sessionSchema);
      if (!existing || existing.expiresAt <= this.now()) throw new CloudError('CLOUD_SESSION_REQUIRED', 401);
      assertAccountNotSuspended(this.store, existing.accountId);
      this.store.remove('device-session', oldHash);
      const platform: ClientPlatform = existing.platform ?? 'desktop';
      const newToken = secret(), expiresAt = this.now() + this.ttlForPlatform(platform);
      this.store.insert('device-session', hash(newToken), { accountId: existing.accountId, expiresAt, platform });
      return {
        token: newToken,
        expiresAt,
        session: { accountId: existing.accountId, platform, ...this.creditAccess(existing.accountId) },
      };
    });
  }

  account(token: string, options?: { readonly allowSuspended?: boolean }) {
    this.store.removeExpired('device-session', this.now());
    const session = this.store.get('device-session', hash(token), sessionSchema);
    if (!session || session.expiresAt <= this.now()) throw new CloudError('CLOUD_SESSION_REQUIRED', 401);
    if (!options?.allowSuspended) assertAccountNotSuspended(this.store, session.accountId);
    return session.accountId;
  }

  sessionPlatform(token: string, defaultWhenMissing: boolean): ClientPlatform | undefined {
    const session = this.store.get('device-session', hash(token), sessionSchema);
    if (!session || session.expiresAt <= this.now()) return undefined;
    return session.platform ?? (defaultWhenMissing ? 'desktop' : undefined);
  }

  creditAccess(accountId: string): { creditAccess?: boolean } {
    if (this.betaAccounts === undefined) return {};
    if (this.betaAccounts.has(accountId)) return { creditAccess: true };
    const role = accountId ? getMemberProfile(this.store, accountId)?.role : undefined;
    return { creditAccess: role === 'admin' || role === 'beta' };
  }

  revoke(token: string) { this.store.remove('device-session', hash(token)); }

  deleteAccount(accountId: string, options?: Omit<DeleteAccountOptions, 'now'>) {
    return deleteAccount(this.store, accountId, { ...options, now: this.now });
  }
}

export function createCloudAuth(
  store: CloudStore,
  config: OidcConfig,
  now = Date.now,
  betaAccounts?: string,
  options?: CloudAuthOptions,
) {
  const accounts = betaAccounts === undefined ? undefined : new Set(betaAccounts.split(',').map(value => value.trim()).filter(Boolean));
  return new CloudAuthService(store, config, now, accounts, options);
}
export type CloudAuth = ReturnType<typeof createCloudAuth>;
