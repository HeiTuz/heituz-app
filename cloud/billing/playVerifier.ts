import { createSign } from 'node:crypto';
import { z } from 'zod';
import { findStoreProduct } from '../../shared/cloud/storeCatalog.js';
import { CloudError } from '../errors.js';
import type { StoreReceiptVerifier, StoreVerifyInput, VerifiedStoreTransaction, VerifiedTransactionStatus } from './storeVerifier.js';

export const playServiceAccountSchema = z.object({
  client_email: z.string().email(),
  private_key: z.string().min(1),
  token_uri: z.string().url().default('https://oauth2.googleapis.com/token'),
});
export type PlayServiceAccount = z.infer<typeof playServiceAccountSchema>;

export interface PlayVerifierConfig {
  readonly packageName: string;
  readonly serviceAccount: PlayServiceAccount;
  readonly now?: () => number;
  readonly fetchImpl?: typeof fetch;
}

const ANDROID_PUBLISHER_SCOPE = 'https://www.googleapis.com/auth/androidpublisher';

const productPurchaseSchema = z.object({
  orderId: z.string().optional(),
  purchaseState: z.number().int(),
  purchaseTimeMillis: z.coerce.number(),
  purchaseType: z.number().int().optional(),
});

const subscriptionV2Schema = z.object({
  latestOrderId: z.string().optional(),
  subscriptionState: z.string(),
  startTime: z.string().optional(),
  testPurchase: z.unknown().optional(),
  lineItems: z.array(z.object({
    productId: z.string(),
    expiryTime: z.string(),
  })).min(1),
});

const rtdnEnvelopeSchema = z.object({
  message: z.object({ data: z.string().min(1) }),
});

const rtdnPayloadSchema = z.object({
  packageName: z.string(),
  subscriptionNotification: z.object({
    subscriptionId: z.string(),
    purchaseToken: z.string(),
    notificationType: z.number().int(),
  }).optional(),
  oneTimeProductNotification: z.object({
    sku: z.string(),
    purchaseToken: z.string(),
    notificationType: z.number().int(),
  }).optional(),
});

function createJwtAssertion(account: PlayServiceAccount, nowMs: number): string {
  const iat = Math.floor(nowMs / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const claims = Buffer.from(JSON.stringify({
    iss: account.client_email,
    scope: ANDROID_PUBLISHER_SCOPE,
    aud: account.token_uri,
    iat,
    exp: iat + 3600,
  })).toString('base64url');
  const unsigned = `${header}.${claims}`;
  const signer = createSign('RSA-SHA256');
  signer.update(unsigned);
  return `${unsigned}.${signer.sign(account.private_key).toString('base64url')}`;
}

function createTokenProvider(account: PlayServiceAccount, now: () => number, fetchImpl: typeof fetch) {
  let cached: { token: string; expiresAt: number } | null = null;
  return async (): Promise<string> => {
    if (cached && cached.expiresAt - 60_000 > now()) return cached.token;
    const body = new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: createJwtAssertion(account, now()),
    }).toString();
    const res = await fetchImpl(account.token_uri, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
    });
    if (!res.ok) throw new CloudError('STORE_PLAY_AUTH_FAILED', 502);
    const parsed = z.object({ access_token: z.string().min(1), expires_in: z.number().positive() }).parse(await res.json());
    cached = { token: parsed.access_token, expiresAt: now() + parsed.expires_in * 1000 };
    return cached.token;
  };
}

function mapPlaySubState(state: string): VerifiedTransactionStatus {
  if (state === 'SUBSCRIPTION_STATE_ACTIVE' || state === 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD') return 'purchased';
  if (state === 'SUBSCRIPTION_STATE_REVOKED') return 'revoked';
  if (state === 'SUBSCRIPTION_STATE_EXPIRED' || state === 'SUBSCRIPTION_STATE_CANCELED') return 'expired';
  throw new CloudError('STORE_TRANSACTION_NOT_GRANTABLE', 409);
}

async function verifyPackPurchase(
  config: PlayVerifierConfig,
  input: StoreVerifyInput,
  bearerToken: string,
  fetchImpl: typeof fetch,
): Promise<VerifiedStoreTransaction> {
  const url = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(config.packageName)}/purchases/products/${encodeURIComponent(input.productId)}/tokens/${encodeURIComponent(input.receiptData)}`;
  const res = await fetchImpl(url, { headers: { authorization: `Bearer ${bearerToken}` } });
  if (!res.ok) throw new CloudError('STORE_RECEIPT_INVALID', 400);
  const data = productPurchaseSchema.parse(await res.json());
  if (data.purchaseState !== 0 && data.purchaseState !== 1) throw new CloudError('STORE_TRANSACTION_NOT_GRANTABLE', 409);
  const txId = data.orderId || input.transactionId;
  return {
    store: 'play',
    productId: input.productId,
    transactionId: txId,
    originalTransactionId: txId,
    status: data.purchaseState === 0 ? 'purchased' : 'refunded',
    purchasedAt: data.purchaseTimeMillis,
    expiresAt: null,
    environment: data.purchaseType === 0 ? 'sandbox' : 'production',
  };
}

async function verifySubscriptionPurchase(
  config: PlayVerifierConfig,
  input: StoreVerifyInput,
  bearerToken: string,
  fetchImpl: typeof fetch,
  nowMs: number,
): Promise<VerifiedStoreTransaction> {
  const url = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(config.packageName)}/purchases/subscriptionsv2/tokens/${encodeURIComponent(input.receiptData)}`;
  const res = await fetchImpl(url, { headers: { authorization: `Bearer ${bearerToken}` } });
  if (!res.ok) throw new CloudError('STORE_RECEIPT_INVALID', 400);
  const data = subscriptionV2Schema.parse(await res.json());
  const line = data.lineItems[0]!;
  return {
    store: 'play',
    productId: line.productId,
    transactionId: data.latestOrderId || input.transactionId,
    originalTransactionId: input.receiptData,
    status: mapPlaySubState(data.subscriptionState),
    purchasedAt: data.startTime ? Date.parse(data.startTime) : nowMs,
    expiresAt: Date.parse(line.expiryTime),
    environment: data.testPurchase !== undefined ? 'sandbox' : 'production',
  };
}

export type PlayRtdnEvent =
  | { readonly kind: 'subscription'; readonly productId: string; readonly purchaseToken: string; readonly notificationType: number }
  | { readonly kind: 'product'; readonly productId: string; readonly purchaseToken: string; readonly notificationType: number }
  | null;

export function createPlayStoreVerifier(config: PlayVerifierConfig): StoreReceiptVerifier & {
  parseRtdn(body: unknown): PlayRtdnEvent;
} {
  const now = config.now ?? Date.now;
  const fetchImpl = config.fetchImpl ?? fetch;
  const getToken = createTokenProvider(config.serviceAccount, now, fetchImpl);
  return {
    async verify(input: StoreVerifyInput): Promise<VerifiedStoreTransaction> {
      if (input.store !== 'play') throw new CloudError('STORE_RECEIPT_MISMATCH', 400);
      const product = findStoreProduct(input.productId);
      if (!product) throw new CloudError('STORE_PRODUCT_UNKNOWN', 400);
      const token = await getToken();
      return product.kind === 'pack'
        ? verifyPackPurchase(config, input, token, fetchImpl)
        : verifySubscriptionPurchase(config, input, token, fetchImpl, now());
    },
    parseRtdn(body: unknown): PlayRtdnEvent {
      const env = rtdnEnvelopeSchema.parse(body);
      const decoded = JSON.parse(Buffer.from(env.message.data, 'base64').toString('utf8')) as unknown;
      const payload = rtdnPayloadSchema.parse(decoded);
      if (payload.packageName !== config.packageName) throw new CloudError('STORE_BUNDLE_MISMATCH', 400);
      if (payload.subscriptionNotification) {
        return { kind: 'subscription', productId: payload.subscriptionNotification.subscriptionId,
          purchaseToken: payload.subscriptionNotification.purchaseToken, notificationType: payload.subscriptionNotification.notificationType };
      }
      if (payload.oneTimeProductNotification) {
        return { kind: 'product', productId: payload.oneTimeProductNotification.sku,
          purchaseToken: payload.oneTimeProductNotification.purchaseToken, notificationType: payload.oneTimeProductNotification.notificationType };
      }
      return null;
    },
  };
}
export type PlayStoreVerifier = ReturnType<typeof createPlayStoreVerifier>;
