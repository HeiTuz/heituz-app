import { createVerify, X509Certificate } from 'node:crypto';
import { z } from 'zod';
import { CloudError } from '../errors.js';
import type { StoreReceiptVerifier, StoreVerifyInput, VerifiedStoreTransaction, VerifiedTransactionStatus } from './storeVerifier.js';

export interface AppleVerifierConfig {
  readonly bundleId: string;
  readonly trustedRootCaPems: readonly string[];
  readonly now?: () => number;
}

const jwsHeaderSchema = z.object({
  alg: z.literal('ES256'),
  x5c: z.array(z.string().min(1)).min(2),
});

export const appleTransactionPayloadSchema = z.object({
  bundleId: z.string(),
  transactionId: z.string(),
  originalTransactionId: z.string(),
  productId: z.string(),
  purchaseDate: z.number(),
  expiresDate: z.number().optional(),
  revocationDate: z.number().optional(),
  environment: z.enum(['Sandbox', 'Production']),
});
export type AppleTransactionPayload = z.infer<typeof appleTransactionPayloadSchema>;

const appleNotificationPayloadSchema = z.object({
  notificationType: z.string(),
  subtype: z.string().optional(),
  data: z.object({
    bundleId: z.string().optional(),
    signedTransactionInfo: z.string().optional(),
  }).optional(),
});

function derBase64ToPem(b64: string): string {
  const clean = b64.replace(/\s+/g, '');
  const lines = clean.match(/.{1,64}/g) ?? [clean];
  return `-----BEGIN CERTIFICATE-----\n${lines.join('\n')}\n-----END CERTIFICATE-----\n`;
}

function parseJsonB64Url(segment: string): unknown {
  try {
    return JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
  } catch {
    throw new CloudError('STORE_RECEIPT_INVALID', 400);
  }
}

function verifyCertChain(certs: readonly X509Certificate[], roots: readonly X509Certificate[], nowMs: number): void {
  const leaf = certs[0];
  const tail = certs[certs.length - 1];
  if (!leaf || !tail) throw new CloudError('STORE_RECEIPT_UNTRUSTED_CHAIN', 400);
  for (let i = 0; i < certs.length - 1; i++) {
    const child = certs[i];
    const parent = certs[i + 1];
    if (!child || !parent || !child.verify(parent.publicKey)) {
      throw new CloudError('STORE_RECEIPT_UNTRUSTED_CHAIN', 400);
    }
  }
  const trusted = roots.some(root => tail.fingerprint256 === root.fingerprint256 || tail.verify(root.publicKey));
  if (!trusted) throw new CloudError('STORE_RECEIPT_UNTRUSTED_CHAIN', 400);
  const validFrom = Date.parse(leaf.validFrom);
  const validTo = Date.parse(leaf.validTo);
  if (Number.isNaN(validFrom) || Number.isNaN(validTo) || nowMs < validFrom || nowMs > validTo) {
    throw new CloudError('STORE_RECEIPT_CERT_EXPIRED', 400);
  }
}

export function verifyAppleJws<T>(
  jws: string,
  trustedRootCaPems: readonly string[],
  now: () => number,
  payloadSchema: z.ZodType<T>,
): T {
  const parts = jws.split('.');
  const headerB64 = parts[0], payloadB64 = parts[1], sigB64 = parts[2];
  if (parts.length !== 3 || !headerB64 || !payloadB64 || !sigB64) {
    throw new CloudError('STORE_RECEIPT_INVALID', 400);
  }
  const headerParsed = jwsHeaderSchema.safeParse(parseJsonB64Url(headerB64));
  if (!headerParsed.success) throw new CloudError('STORE_RECEIPT_INVALID', 400);
  const certs = headerParsed.data.x5c.map(item => new X509Certificate(derBase64ToPem(item)));
  const roots = trustedRootCaPems.map(pem => new X509Certificate(pem));
  verifyCertChain(certs, roots, now());
  const leaf = certs[0]!;
  const verifier = createVerify('SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  const ok = verifier.verify({ key: leaf.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(sigB64, 'base64url'));
  if (!ok) throw new CloudError('STORE_RECEIPT_INVALID', 400);
  const payload = payloadSchema.safeParse(parseJsonB64Url(payloadB64));
  if (!payload.success) throw new CloudError('STORE_RECEIPT_INVALID', 400);
  return payload.data;
}

function resolveAppleStatus(
  payload: AppleTransactionPayload,
  nowMs: number,
  overrideStatus?: VerifiedTransactionStatus,
): VerifiedTransactionStatus {
  if (overrideStatus) return overrideStatus;
  if (payload.revocationDate !== undefined) return 'revoked';
  if (payload.expiresDate !== undefined && payload.expiresDate <= nowMs) return 'expired';
  return 'purchased';
}

function mapAppleTransaction(
  payload: AppleTransactionPayload,
  expectedBundleId: string,
  now: () => number,
  overrideStatus?: VerifiedTransactionStatus,
): VerifiedStoreTransaction {
  if (payload.bundleId !== expectedBundleId) {
    throw new CloudError('STORE_BUNDLE_MISMATCH', 400);
  }
  return {
    store: 'app_store',
    productId: payload.productId,
    transactionId: payload.transactionId,
    originalTransactionId: payload.originalTransactionId,
    status: resolveAppleStatus(payload, now(), overrideStatus),
    purchasedAt: payload.purchaseDate,
    expiresAt: payload.expiresDate ?? null,
    environment: payload.environment === 'Sandbox' ? 'sandbox' : 'production',
  };
}

function notificationStatusOverride(notificationType: string): VerifiedTransactionStatus | undefined {
  if (notificationType === 'REFUND') return 'refunded';
  if (notificationType === 'REVOKE') return 'revoked';
  if (notificationType === 'DID_RENEW') return 'renewed';
  if (notificationType === 'EXPIRED') return 'expired';
  return undefined;
}

export function createAppleStoreVerifier(config: AppleVerifierConfig): StoreReceiptVerifier & {
  verifyNotification(signedPayload: string): Promise<{
    readonly notificationType: string;
    readonly transaction: VerifiedStoreTransaction | null;
  }>;
} {
  const now = config.now ?? Date.now;
  return {
    async verify(input: StoreVerifyInput): Promise<VerifiedStoreTransaction> {
      if (input.store !== 'app_store') throw new CloudError('STORE_RECEIPT_MISMATCH', 400);
      const payload = verifyAppleJws(input.receiptData, config.trustedRootCaPems, now, appleTransactionPayloadSchema);
      return mapAppleTransaction(payload, config.bundleId, now);
    },
    async verifyNotification(signedPayload: string) {
      const outer = verifyAppleJws(signedPayload, config.trustedRootCaPems, now, appleNotificationPayloadSchema);
      if (outer.data?.bundleId && outer.data.bundleId !== config.bundleId) {
        throw new CloudError('STORE_BUNDLE_MISMATCH', 400);
      }
      const signedTx = outer.data?.signedTransactionInfo;
      if (!signedTx) return { notificationType: outer.notificationType, transaction: null };
      const txPayload = verifyAppleJws(signedTx, config.trustedRootCaPems, now, appleTransactionPayloadSchema);
      const transaction = mapAppleTransaction(txPayload, config.bundleId, now, notificationStatusOverride(outer.notificationType));
      return { notificationType: outer.notificationType, transaction };
    },
  };
}
export type AppleStoreVerifier = ReturnType<typeof createAppleStoreVerifier>;
