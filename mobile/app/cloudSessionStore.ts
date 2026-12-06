const REMOTE_URL_PATTERN = /^https:\/\/[^/\s]+$/;
const UUID_PATTERN = /^[\da-f-]{36}$/i;

export const REFRESH_WINDOW_MS = 7 * 86400_000;

export type StoredCloudSession = {
  token: string;
  accountId: string;
  email?: string;
  expiresAt: number;
};

export type CloudConfig = {
  isLocalFixtureCloud: boolean;
  isRemoteCloud: boolean;
  cloudBaseUrl: string;
  localCloudEnabled: boolean;
};

export function resolveCloudConfig(
  localUrl: string | undefined,
  remoteUrl: string | undefined,
  isDev: boolean,
): CloudConfig {
  const isLocalFixtureCloud = isDev && localUrl === 'http://127.0.0.1:8231';
  const trimmedRemote = typeof remoteUrl === 'string' ? remoteUrl.trim() : '';
  const isRemoteCloud = !isLocalFixtureCloud && REMOTE_URL_PATTERN.test(trimmedRemote);
  const cloudBaseUrl = isLocalFixtureCloud ? localUrl : isRemoteCloud ? trimmedRemote : '';
  return {
    isLocalFixtureCloud,
    isRemoteCloud,
    cloudBaseUrl,
    localCloudEnabled: isLocalFixtureCloud || isRemoteCloud,
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function parseStoredCloudSession(raw: unknown): StoredCloudSession | null {
  const obj = asRecord(raw);
  if (!obj) return null;
  const nested = asRecord(obj.session);
  const token = typeof obj.token === 'string' ? obj.token.trim() : '';
  const accountIdRaw = typeof obj.accountId === 'string' ? obj.accountId : nested?.accountId;
  const accountId = typeof accountIdRaw === 'string' ? accountIdRaw.trim() : '';
  const expiresAt = typeof obj.expiresAt === 'number' ? obj.expiresAt : Number.NaN;
  const emailRaw = typeof obj.email === 'string' ? obj.email : nested?.email;
  const email = typeof emailRaw === 'string' && emailRaw.trim().length > 0 ? emailRaw.trim() : undefined;
  if (!token || !UUID_PATTERN.test(accountId) || !Number.isFinite(expiresAt) || expiresAt <= 0) {
    return null;
  }
  return email ? { token, accountId, email, expiresAt } : { token, accountId, expiresAt };
}

export function parseNativeAuthPayload(raw: string): StoredCloudSession {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('CLOUD_LOGIN_RESPONSE_INVALID');
  }
  const session = parseStoredCloudSession(parsed);
  if (!session) throw new Error('CLOUD_LOGIN_SESSION_INVALID');
  return session;
}

export function sessionNeedsRefresh(session: Pick<StoredCloudSession, 'expiresAt'>, now = Date.now()): boolean {
  return session.expiresAt - now < REFRESH_WINDOW_MS;
}
