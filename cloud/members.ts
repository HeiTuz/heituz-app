import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import type express from 'express';
import { z } from 'zod';
import type { ClientPlatform } from '../shared/cloud/auth.js';
import {
  adminAuditLogSchema,
  changePasswordSchema,
  emailLoginSchema,
  emailRegisterSchema,
  memberProfileSchema,
  publicMemberSchema,
  updateProfileSchema,
  type AdminAuditLog,
  type MemberAuthMethod,
  type MemberProfile,
  type MemberStatus,
  type PublicMember,
} from '../shared/cloud/members.js';
import { bearer } from './app.js';
import { CloudError } from './errors.js';
import { assertAccountNotSuspended } from './reports.js';
import type { CloudStore } from './store.js';
import type { CloudWallet } from './wallet.js';

export const MEMBER_PROFILE_SCOPE = 'member-profile';
export const EMAIL_CREDENTIAL_SCOPE = 'email-credential';
export const ADMIN_AUDIT_SCOPE = 'admin-audit';

const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 } as const;
const DUMMY_PASSWORD_HASH = hashPassword('dummy-constant-time-check-password');

const emailCredentialSchema = z.object({
  email: z.string().min(1),
  accountId: z.string().min(1),
  passwordHash: z.string().min(1),
  createdAt: z.number(),
  updatedAt: z.number(),
}).strict();

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function parseAdminEmailSet(raw?: string): ReadonlySet<string> {
  if (!raw) return new Set();
  return new Set(raw.split(',').map(v => normalizeEmail(v)).filter(Boolean));
}

export function toPublicMember(profile: MemberProfile): PublicMember {
  return publicMemberSchema.parse({
    accountId: profile.accountId,
    email: profile.email,
    displayName: profile.displayName,
    role: profile.role,
    status: profile.status,
    providers: profile.providers,
    marketingAgreed: profile.marketingAgreed,
    createdAt: profile.createdAt,
    updatedAt: profile.updatedAt,
    lastLoginAt: profile.lastLoginAt,
    lastPlatform: profile.lastPlatform,
  });
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const derived = scryptSync(password, salt, 64, SCRYPT_PARAMS);
  return `scrypt$${SCRYPT_PARAMS.N}$${SCRYPT_PARAMS.r}$${SCRYPT_PARAMS.p}$${salt.toString('hex')}$${derived.toString('hex')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const N = Number(parts[1]), r = Number(parts[2]), p = Number(parts[3]);
  const saltHex = parts[4], hashHex = parts[5];
  if (!saltHex || !hashHex || !Number.isSafeInteger(N) || !Number.isSafeInteger(r) || !Number.isSafeInteger(p)) return false;
  const salt = Buffer.from(saltHex, 'hex');
  const expected = Buffer.from(hashHex, 'hex');
  if (!salt.length || !expected.length) return false;
  const actual = scryptSync(password, salt, expected.length, { N, r, p });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function getMemberProfile(store: CloudStore, accountId: string): MemberProfile | undefined {
  return store.get(MEMBER_PROFILE_SCOPE, accountId, memberProfileSchema);
}

export function listMemberProfiles(store: CloudStore): MemberProfile[] {
  return store.list(MEMBER_PROFILE_SCOPE, memberProfileSchema);
}

function defaultDisplayName(email: string | null | undefined, accountId: string): string {
  if (email) {
    const local = email.split('@')[0]?.trim();
    if (local) return local.slice(0, 60);
  }
  return `회원-${accountId.slice(0, 8)}`;
}

export function upsertSocialMember(
  store: CloudStore,
  input: {
    readonly accountId: string;
    readonly provider: 'google' | 'apple';
    readonly email?: string | null;
    readonly displayName?: string | null;
    readonly platform: ClientPlatform;
    readonly adminEmails?: ReadonlySet<string> | undefined;
  },
  nowMs: number,
): MemberProfile {
  const email = input.email ? normalizeEmail(input.email) : null;
  const existing = getMemberProfile(store, input.accountId);
  if (!existing) {
    const isBootstrapAdmin = Boolean(email && input.adminEmails?.has(email));
    const profile: MemberProfile = {
      accountId: input.accountId,
      email,
      displayName: input.displayName?.trim() || defaultDisplayName(email, input.accountId),
      role: isBootstrapAdmin ? 'admin' : 'member',
      status: 'active',
      providers: [input.provider],
      marketingAgreed: false,
      adminNote: '',
      createdAt: nowMs,
      updatedAt: nowMs,
      lastLoginAt: nowMs,
      lastPlatform: input.platform,
    };
    store.put(MEMBER_PROFILE_SCOPE, input.accountId, profile);
    return profile;
  }
  const providers: MemberAuthMethod[] = existing.providers.includes(input.provider)
    ? existing.providers
    : [...existing.providers, input.provider];
  const updated: MemberProfile = {
    ...existing,
    email: existing.email ?? email,
    status: 'active',
    providers,
    updatedAt: nowMs,
    lastLoginAt: nowMs,
    lastPlatform: input.platform,
  };
  store.put(MEMBER_PROFILE_SCOPE, input.accountId, updated);
  return updated;
}

export type IssueDirectSessionFn = (
  accountId: string,
  platform: ClientPlatform,
) => { readonly accountId: string; readonly token: string; readonly expiresAt: number; readonly platform: ClientPlatform };

export function registerEmailMember(
  store: CloudStore,
  issueSession: IssueDirectSessionFn,
  rawInput: unknown,
  options: { readonly adminEmails?: ReadonlySet<string> | undefined; readonly now?: (() => number) | undefined } = {},
) {
  const input = emailRegisterSchema.parse(rawInput);
  const email = normalizeEmail(input.email);
  const nowMs = (options.now ?? Date.now)();
  return store.transaction(() => {
    if (
      store.get(EMAIL_CREDENTIAL_SCOPE, email, emailCredentialSchema)
      || listMemberProfiles(store).some(profile => profile.email === email)
    ) {
      throw new CloudError('AUTH_EMAIL_ALREADY_EXISTS', 409);
    }
    const accountId = randomUUID();
    store.insert(EMAIL_CREDENTIAL_SCOPE, email, {
      email, accountId, passwordHash: hashPassword(input.password), createdAt: nowMs, updatedAt: nowMs,
    });
    const profile: MemberProfile = {
      accountId,
      email,
      displayName: input.displayName,
      role: 'member',
      status: 'active',
      providers: ['email'],
      marketingAgreed: input.marketingAgreed,
      adminNote: '',
      createdAt: nowMs,
      updatedAt: nowMs,
      lastLoginAt: nowMs,
      lastPlatform: input.platform,
    };
    store.put(MEMBER_PROFILE_SCOPE, accountId, profile);
    const issued = issueSession(accountId, input.platform);
    return { token: issued.token, expiresAt: issued.expiresAt, accountId, member: toPublicMember(profile) };
  });
}

function verifyEmailCred(store: CloudStore, email: string, password: string) {
  const cred = store.get(EMAIL_CREDENTIAL_SCOPE, email, emailCredentialSchema);
  const valid = verifyPassword(password, cred?.passwordHash ?? DUMMY_PASSWORD_HASH);
  if (!cred || !valid) throw new CloudError('AUTH_INVALID_CREDENTIALS', 401);
  return cred;
}

export function authenticateEmailForDeletion(store: CloudStore, rawInput: unknown): string {
  const input = emailLoginSchema.parse(rawInput);
  return verifyEmailCred(store, normalizeEmail(input.email), input.password).accountId;
}

export function loginEmailMember(
  store: CloudStore,
  issueSession: IssueDirectSessionFn,
  rawInput: unknown,
  options: { readonly now?: (() => number) | undefined } = {},
) {
  const input = emailLoginSchema.parse(rawInput);
  const email = normalizeEmail(input.email);
  const nowMs = (options.now ?? Date.now)();
  const cred = verifyEmailCred(store, email, input.password);
  return store.transaction(() => {
    assertAccountNotSuspended(store, cred.accountId);
    const existing = getMemberProfile(store, cred.accountId);
    const profile: MemberProfile = existing
      ? { ...existing, status: 'active', lastLoginAt: nowMs, lastPlatform: input.platform, updatedAt: nowMs }
      : {
          accountId: cred.accountId, email, displayName: defaultDisplayName(email, cred.accountId), role: 'member',
          status: 'active', providers: ['email'], marketingAgreed: false, adminNote: '',
          createdAt: nowMs, updatedAt: nowMs, lastLoginAt: nowMs, lastPlatform: input.platform,
        };
    store.put(MEMBER_PROFILE_SCOPE, cred.accountId, profile);
    const issued = issueSession(cred.accountId, input.platform);
    return { token: issued.token, expiresAt: issued.expiresAt, accountId: cred.accountId, member: toPublicMember(profile) };
  });
}

export function updateMemberProfile(
  store: CloudStore,
  accountId: string,
  rawInput: unknown,
  now: () => number = Date.now,
): PublicMember {
  const input = updateProfileSchema.parse(rawInput);
  return store.transaction(() => {
    const existing = getMemberProfile(store, accountId);
    if (!existing) throw new CloudError('MEMBER_NOT_FOUND', 404);
    const updated: MemberProfile = {
      ...existing,
      ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
      ...(input.marketingAgreed !== undefined ? { marketingAgreed: input.marketingAgreed } : {}),
      updatedAt: now(),
    };
    store.put(MEMBER_PROFILE_SCOPE, accountId, updated);
    return toPublicMember(updated);
  });
}

export function changeEmailPassword(
  store: CloudStore,
  accountId: string,
  rawInput: unknown,
  now: () => number = Date.now,
): { readonly changed: true } {
  const input = changePasswordSchema.parse(rawInput);
  return store.transaction(() => {
    const entry = store.listWhereEntries(EMAIL_CREDENTIAL_SCOPE, 'accountId', [accountId], emailCredentialSchema)[0];
    if (!entry) throw new CloudError('AUTH_PASSWORD_UNAVAILABLE', 400);
    if (!verifyPassword(input.currentPassword, entry.value.passwordHash)) {
      throw new CloudError('AUTH_INVALID_CREDENTIALS', 401);
    }
    store.put(EMAIL_CREDENTIAL_SCOPE, entry.id, {
      ...entry.value,
      passwordHash: hashPassword(input.newPassword),
      updatedAt: now(),
    });
    store.removeWhere('device-session', 'accountId', [accountId]);
    return { changed: true };
  });
}

export function syncMemberStatus(store: CloudStore, accountId: string, status: MemberStatus, nowMs: number): void {
  const existing = getMemberProfile(store, accountId);
  if (!existing) return;
  store.put(MEMBER_PROFILE_SCOPE, accountId, { ...existing, status, updatedAt: nowMs });
}

export function recordAdminAudit(
  store: CloudStore,
  input: { readonly operatorId: string; readonly action: string; readonly targetAccountId?: string | null; readonly detail: string },
  now: () => number = Date.now,
): AdminAuditLog {
  const logId = randomUUID();
  const at = now();
  const record: AdminAuditLog = {
    logId,
    at,
    operatorId: input.operatorId,
    action: input.action,
    targetAccountId: input.targetAccountId ?? null,
    detail: input.detail,
  };
  store.insert(ADMIN_AUDIT_SCOPE, `${String(at).padStart(15, '0')}:${logId}`, record);
  return record;
}

export function listAdminAuditLogs(store: CloudStore, limit = 50): AdminAuditLog[] {
  return store.list(ADMIN_AUDIT_SCOPE, adminAuditLogSchema).slice(-limit).reverse();
}

export function createAdminAccount(
  store: CloudStore,
  input: { readonly email: string; readonly password: string; readonly displayName: string },
  now: () => number = Date.now,
): MemberProfile {
  const email = normalizeEmail(input.email);
  const nowMs = now();
  return store.transaction(() => {
    const existingCred = store.get(EMAIL_CREDENTIAL_SCOPE, email, emailCredentialSchema);
    const accountId = existingCred?.accountId ?? randomUUID();
    const passwordHash = hashPassword(input.password);
    store.put(EMAIL_CREDENTIAL_SCOPE, email, {
      email, accountId, passwordHash, createdAt: existingCred?.createdAt ?? nowMs, updatedAt: nowMs,
    });
    const prev = getMemberProfile(store, accountId);
    const profile: MemberProfile = prev
      ? { ...prev, role: 'admin', status: 'active', displayName: input.displayName.trim() || prev.displayName, updatedAt: nowMs }
      : {
          accountId, email, displayName: input.displayName.trim(), role: 'admin', status: 'active',
          providers: ['email'], marketingAgreed: false, adminNote: '',
          createdAt: nowMs, updatedAt: nowMs, lastLoginAt: nowMs, lastPlatform: 'desktop',
        };
    store.put(MEMBER_PROFILE_SCOPE, accountId, profile);
    return profile;
  });
}

export function purgeMemberRecords(store: CloudStore, accountId: string) {
  return {
    memberProfile: store.removeByIds(MEMBER_PROFILE_SCOPE, [accountId]),
    emailCredential: store.removeWhere(EMAIL_CREDENTIAL_SCOPE, 'accountId', [accountId]),
  };
}

export function mountMemberRoutes(
  app: express.Express,
  auth: {
    account(token: string): string;
    issueDirectSession: IssueDirectSessionFn;
    creditAccess(accountId: string): { creditAccess?: boolean };
  },
  store: CloudStore,
  wallet: CloudWallet,
  options: { readonly adminEmails?: ReadonlySet<string> | undefined; readonly now?: (() => number) | undefined } = {},
): void {
  const account = (req: express.Request) => auth.account(bearer(req.headers.authorization));

  app.post('/v1/auth/register', (req, res) => {
    res.status(201).json(registerEmailMember(store, (id, p) => auth.issueDirectSession(id, p), req.body, options));
  });

  app.post('/v1/auth/login', (req, res) => {
    res.json(loginEmailMember(store, (id, p) => auth.issueDirectSession(id, p), req.body, options));
  });

  app.get('/v1/me', (req, res) => {
    const accountId = account(req);
    const profile = getMemberProfile(store, accountId);
    if (!profile) throw new CloudError('MEMBER_NOT_FOUND', 404);
    res.json({ member: toPublicMember(profile), balance: wallet.balance(accountId), ...auth.creditAccess(accountId) });
  });

  app.patch('/v1/me', (req, res) => {
    const accountId = account(req);
    res.json({ member: updateMemberProfile(store, accountId, req.body, options.now) });
  });

  app.post('/v1/me/password', (req, res) => {
    res.json(changeEmailPassword(store, account(req), req.body, options.now));
  });
}
