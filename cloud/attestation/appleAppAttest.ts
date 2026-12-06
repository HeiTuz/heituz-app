import { createHash, randomUUID, sign as cryptoSign, timingSafeEqual, verify as cryptoVerify, X509Certificate } from 'node:crypto';
import { z } from 'zod';
import { CloudError } from '../errors.js';
import {
  fromDeviceCheckBits,
  toDeviceCheckBits,
  type DeviceAttestationVerifier,
  type DeviceAttestationVerifyInput,
  type DeviceCheckBits,
  type VerifiedDeviceAttestation,
} from './types.js';

export interface AppleDeviceCheckConfig {
  readonly keyId: string;
  readonly privateKeyPem: string;
  readonly sandbox?: boolean | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
}

export interface AppleAppAttestConfig {
  readonly teamId: string;
  readonly bundleId: string;
  readonly trustedRootCaPems: readonly string[];
  readonly allowSandbox?: boolean | undefined;
  readonly now?: (() => number) | undefined;
  readonly deviceCheck?: AppleDeviceCheckConfig | undefined;
}

const PROD_AAGUID = Buffer.from('61707061747465737400000000000000', 'hex');
const SANDBOX_AAGUID = Buffer.from('617070617474657374646576656c6f70', 'hex');
const APPLE_NONCE_OID = Buffer.from('06092a864886f763640802', 'hex');

const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest();

function readCborLen(buf: Buffer, offset: number, ai: number): { readonly len: number; readonly next: number } {
  if (ai < 24) return { len: ai, next: offset };
  const bytes = ai === 24 ? 1 : ai === 25 ? 2 : ai === 26 ? 4 : -1;
  if (bytes < 0 || offset + bytes > buf.length) throw new CloudError('DEVICE_ATTEST_MALFORMED', 400);
  const len = bytes === 1 ? buf.readUInt8(offset) : bytes === 2 ? buf.readUInt16BE(offset) : buf.readUInt32BE(offset);
  return { len, next: offset + bytes };
}

function decodeCborAt(buf: Buffer, offset: number): { readonly value: unknown; readonly next: number } {
  if (offset >= buf.length) throw new CloudError('DEVICE_ATTEST_MALFORMED', 400);
  const head = buf.readUInt8(offset);
  const major = head >> 5;
  const { len, next } = readCborLen(buf, offset + 1, head & 0x1f);
  if (major === 0) return { value: len, next };
  if (major === 2 || major === 3) {
    if (next + len > buf.length) throw new CloudError('DEVICE_ATTEST_MALFORMED', 400);
    const slice = buf.subarray(next, next + len);
    return { value: major === 2 ? slice : slice.toString('utf8'), next: next + len };
  }
  if (major === 4) {
    const items: unknown[] = [];
    let cursor = next;
    for (let i = 0; i < len; i++) {
      const entry = decodeCborAt(buf, cursor);
      items.push(entry.value);
      cursor = entry.next;
    }
    return { value: items, next: cursor };
  }
  if (major === 5) {
    const record: Record<string, unknown> = {};
    let cursor = next;
    for (let i = 0; i < len; i++) {
      const k = decodeCborAt(buf, cursor);
      const v = decodeCborAt(buf, k.next);
      record[String(k.value)] = v.value;
      cursor = v.next;
    }
    return { value: record, next: cursor };
  }
  throw new CloudError('DEVICE_ATTEST_MALFORMED', 400);
}

export function decodeCborValue(buf: Buffer): unknown {
  const { value, next } = decodeCborAt(buf, 0);
  if (next !== buf.length) throw new CloudError('DEVICE_ATTEST_MALFORMED', 400);
  return value;
}

function verifyX5cChain(x5c: readonly Buffer[], roots: readonly X509Certificate[], nowMs: number): X509Certificate {
  const certs = x5c.map(der => new X509Certificate(der));
  for (const cert of certs) {
    const from = Date.parse(cert.validFrom);
    const to = Date.parse(cert.validTo);
    if (!Number.isFinite(from) || !Number.isFinite(to) || nowMs < from || nowMs > to) {
      throw new CloudError('DEVICE_ATTEST_CERT_EXPIRED', 403);
    }
  }
  for (let i = 0; i < certs.length - 1; i++) {
    const child = certs[i];
    const parent = certs[i + 1];
    if (!child || !parent || !child.verify(parent.publicKey)) throw new CloudError('DEVICE_ATTEST_CERT_CHAIN_INVALID', 403);
  }
  const top = certs[certs.length - 1];
  const trusted = top && roots.some(root => root.fingerprint256 === top.fingerprint256 || top.verify(root.publicKey));
  if (!trusted) throw new CloudError('DEVICE_ATTEST_UNTRUSTED_ROOT', 403);
  const leaf = certs[0];
  if (!leaf) throw new CloudError('DEVICE_ATTEST_MALFORMED', 400);
  return leaf;
}

function extractLeafNonce(leaf: X509Certificate): Buffer {
  const idx = leaf.raw.indexOf(APPLE_NONCE_OID);
  if (idx < 0) throw new CloudError('DEVICE_ATTEST_NONCE_MISSING', 403);
  const tail = leaf.raw.subarray(idx + APPLE_NONCE_OID.length, Math.min(leaf.raw.length, idx + APPLE_NONCE_OID.length + 64));
  for (let i = 0; i <= tail.length - 34; i++) {
    if (tail[i] === 0x04 && tail[i + 1] === 0x20) return tail.subarray(i + 2, i + 34);
  }
  throw new CloudError('DEVICE_ATTEST_NONCE_MISSING', 403);
}

function extractEcUncompressedPoint(leaf: X509Certificate): Buffer {
  const spki = leaf.publicKey.export({ type: 'spki', format: 'der' });
  const point = spki.subarray(spki.length - 65);
  if (point.length !== 65 || point[0] !== 0x04) throw new CloudError('DEVICE_ATTEST_KEY_INVALID', 403);
  return point;
}

function validateAttestAuthData(
  authData: Buffer,
  expectedRpIdHash: Buffer,
  keyIdBuf: Buffer,
  leaf: X509Certificate,
  allowSandbox: boolean,
): { readonly environment: 'production' | 'sandbox'; readonly canonicalKeyId: string } {
  if (authData.length < 55) throw new CloudError('DEVICE_ATTEST_MALFORMED', 400);
  if (!timingSafeEqual(authData.subarray(0, 32), expectedRpIdHash)) throw new CloudError('DEVICE_ATTEST_RPID_MISMATCH', 403);
  if (authData.readUInt32BE(33) !== 0) throw new CloudError('DEVICE_ATTEST_SIGNCOUNT_NONZERO', 403);
  const aaguid = authData.subarray(37, 53);
  const env = timingSafeEqual(aaguid, PROD_AAGUID) ? 'production' : timingSafeEqual(aaguid, SANDBOX_AAGUID) ? 'sandbox' : null;
  if (!env) throw new CloudError('DEVICE_ATTEST_INVALID_AAGUID', 403);
  if (env === 'sandbox' && !allowSandbox) throw new CloudError('DEVICE_ATTEST_SANDBOX_REJECTED', 403);
  const credLen = authData.readUInt16BE(53);
  if (authData.length < 55 + credLen) throw new CloudError('DEVICE_ATTEST_MALFORMED', 400);
  const credId = authData.subarray(55, 55 + credLen);
  const keyHash = sha256(extractEcUncompressedPoint(leaf));
  if (
    credId.length !== keyHash.length
    || credId.length !== keyIdBuf.length
    || !timingSafeEqual(credId, keyIdBuf)
    || !timingSafeEqual(credId, keyHash)
  ) {
    throw new CloudError('DEVICE_ATTEST_KEY_ID_MISMATCH', 403);
  }
  return { environment: env, canonicalKeyId: credId.toString('base64') };
}

function signDeviceCheckJwt(teamId: string, config: AppleDeviceCheckConfig, nowMs: number): string {
  const header = Buffer.from(JSON.stringify({ alg: 'ES256', kid: config.keyId })).toString('base64url');
  const claims = Buffer.from(JSON.stringify({ iss: teamId, iat: Math.floor(nowMs / 1000) })).toString('base64url');
  const unsigned = `${header}.${claims}`;
  const sig = cryptoSign('sha256', Buffer.from(unsigned), { key: config.privateKeyPem, dsaEncoding: 'ieee-p1363' });
  return `${unsigned}.${sig.toString('base64url')}`;
}

async function callDeviceCheck(
  teamId: string,
  config: AppleDeviceCheckConfig,
  path: string,
  payload: Record<string, unknown>,
  nowMs: number,
): Promise<Response> {
  const host = config.sandbox ? 'https://api.development.devicecheck.apple.com' : 'https://api.devicecheck.apple.com';
  const jwt = signDeviceCheckJwt(teamId, config, nowMs);
  return (config.fetchImpl ?? fetch)(`${host}${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${jwt}`, 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

async function queryDeviceCheckBits(
  teamId: string,
  config: AppleDeviceCheckConfig,
  deviceToken: string,
  nowMs: number,
): Promise<DeviceCheckBits> {
  const res = await callDeviceCheck(teamId, config, '/v1/query_two_bits', {
    device_token: deviceToken,
    transaction_id: randomUUID(),
    timestamp: nowMs,
  }, nowMs);
  if (!res.ok) throw new CloudError('DEVICE_CHECK_QUERY_FAILED', 502);
  const text = await res.text();
  if (text.includes('Failed to find bit state')) return { dailyFreeUsed: false, enrollmentExhausted: false };
  const parsed = z.object({ bit0: z.boolean(), bit1: z.boolean() }).safeParse(JSON.parse(text));
  if (!parsed.success) throw new CloudError('DEVICE_CHECK_RESPONSE_INVALID', 502);
  return fromDeviceCheckBits(parsed.data);
}

function verifyAssertion(
  input: DeviceAttestationVerifyInput,
  expectedRpIdHash: Buffer,
): VerifiedDeviceAttestation {
  if (!input.keyId || !input.assertion || !input.existingPublicKeyPem) {
    throw new CloudError('DEVICE_ATTEST_KEY_NOT_REGISTERED', 403);
  }
  const decoded = decodeCborValue(Buffer.from(input.assertion, 'base64'));
  const parsed = z.object({ signature: z.instanceof(Buffer), authenticatorData: z.instanceof(Buffer) }).safeParse(decoded);
  if (!parsed.success) throw new CloudError('DEVICE_ATTEST_MALFORMED', 400);
  const { authenticatorData, signature } = parsed.data;
  if (authenticatorData.length < 37) throw new CloudError('DEVICE_ATTEST_MALFORMED', 400);
  if (!timingSafeEqual(authenticatorData.subarray(0, 32), expectedRpIdHash)) throw new CloudError('DEVICE_ATTEST_RPID_MISMATCH', 403);
  const signCount = authenticatorData.readUInt32BE(33);
  if (signCount <= (input.previousSignCount ?? 0)) throw new CloudError('DEVICE_ATTEST_REPLAY_DETECTED', 409);
  const clientData = resolveClientData(input.clientData, input.challenge);
  const nonce = sha256(Buffer.concat([authenticatorData, sha256(clientData)]));
  if (!cryptoVerify('sha256', nonce, input.existingPublicKeyPem, signature)) {
    throw new CloudError('DEVICE_ATTEST_SIGNATURE_INVALID', 403);
  }
  return { platform: 'ios', deviceKey: input.keyId, publicKeyPem: input.existingPublicKeyPem, signCount, environment: 'production' };
}

function resolveClientData(clientData: string | undefined, challenge: string): string {
  if (!clientData) return challenge;
  if (clientData === challenge) return clientData;
  try {
    const json = JSON.parse(clientData) as { challenge?: unknown };
    if (json.challenge === challenge) return clientData;
  } catch { /* fall through */ }
  throw new CloudError('DEVICE_ATTEST_CHALLENGE_MISMATCH', 403);
}

const attestationObjSchema = z.object({
  fmt: z.literal('apple-appattest'),
  attStmt: z.object({ x5c: z.array(z.instanceof(Buffer)).min(1) }),
  authData: z.instanceof(Buffer),
});

export function createAppleAppAttestVerifier(config: AppleAppAttestConfig): DeviceAttestationVerifier {
  const now = config.now ?? Date.now;
  const expectedRpIdHash = sha256(`${config.teamId}.${config.bundleId}`);
  const roots = config.trustedRootCaPems.map(pem => new X509Certificate(pem));
  const allowSandbox = Boolean(config.allowSandbox);

  return {
    async verify(input) {
      if (input.platform !== 'ios') throw new CloudError('DEVICE_ATTEST_PLATFORM_MISMATCH', 400);
      if (input.assertion) return verifyAssertion(input, expectedRpIdHash);
      if (!input.attestationObject || !input.keyId) throw new CloudError('DEVICE_ATTEST_PAYLOAD_INVALID', 400);
      const parsed = attestationObjSchema.safeParse(decodeCborValue(Buffer.from(input.attestationObject, 'base64')));
      if (!parsed.success) throw new CloudError('DEVICE_ATTEST_MALFORMED', 400);
      const leaf = verifyX5cChain(parsed.data.attStmt.x5c, roots, now());
      const expectedNonce = sha256(Buffer.concat([parsed.data.authData, sha256(input.challenge)]));
      if (!timingSafeEqual(extractLeafNonce(leaf), expectedNonce)) throw new CloudError('DEVICE_ATTEST_NONCE_MISMATCH', 403);
      const { environment, canonicalKeyId } = validateAttestAuthData(
        parsed.data.authData, expectedRpIdHash, Buffer.from(input.keyId, 'base64'), leaf, allowSandbox,
      );
      const publicKeyPem = leaf.publicKey.export({ type: 'spki', format: 'pem' }).toString();
      const bits = config.deviceCheck && input.deviceCheckToken
        ? await queryDeviceCheckBits(config.teamId, config.deviceCheck, input.deviceCheckToken, now()) : undefined;
      return { platform: 'ios', deviceKey: canonicalKeyId, publicKeyPem, signCount: 0, environment, ...(bits ? { bits } : {}) };
    },
    async updateBits(input) {
      if (!config.deviceCheck) return;
      const { bit0, bit1 } = toDeviceCheckBits(input.bits);
      const nowMs = now();
      const res = await callDeviceCheck(config.teamId, config.deviceCheck, '/v1/update_two_bits', {
        device_token: input.deviceCheckToken, transaction_id: randomUUID(), timestamp: nowMs, bit0, bit1,
      }, nowMs);
      if (!res.ok) throw new CloudError('DEVICE_CHECK_UPDATE_FAILED', 502);
    },
  };
}
