import { timingSafeEqual } from 'node:crypto';
import type express from 'express';
import { z } from 'zod';
import { STORE_CATALOG } from '../../shared/cloud/storeCatalog.js';
import { bearer } from '../app.js';
import type { CloudAuth } from '../auth.js';
import { CloudError } from '../errors.js';
import type { CloudWallet } from '../wallet.js';
import type { AppleStoreVerifier } from './appleVerifier.js';
import type { MobileIapService } from './mobileIap.js';
import type { PlayStoreVerifier } from './playVerifier.js';

export interface StoreNotificationHandlers {
  readonly apple?: AppleStoreVerifier;
  readonly play?: PlayStoreVerifier;
  readonly playRtdnToken?: string;
}

function safeTokenMatch(provided: string | undefined, expected: string | undefined): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function extractPlayToken(req: express.Request): string | undefined {
  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith('Bearer ')) return authHeader.slice(7);
  return typeof req.query.token === 'string' ? req.query.token : undefined;
}

export function mountMobileIapRoutes(
  app: express.Express,
  auth: CloudAuth,
  wallet: CloudWallet,
  iap: MobileIapService,
  notifications?: StoreNotificationHandlers,
) {
  const account = (req: express.Request) => auth.account(bearer(req.headers.authorization));

  app.get('/v1/store/catalog', (_req, res) => {
    res.json({ products: STORE_CATALOG });
  });

  app.get('/v1/store/subscription', (req, res) => {
    const accountId = account(req);
    res.json({
      subscription: iap.activeSubscription(accountId),
      purchases: iap.listPurchases(accountId),
      balance: wallet.balance(accountId),
    });
  });

  app.post('/v1/store/verify', async (req, res) => {
    res.json(await iap.verifyAndGrant(account(req), req.body));
  });

  app.post('/v1/store/restore', async (req, res) => {
    res.json(await iap.restorePurchases(account(req), req.body));
  });

  if (notifications?.apple) {
    const apple = notifications.apple;
    app.post('/v1/store/notifications/apple', async (req, res) => {
      const { signedPayload } = z.object({ signedPayload: z.string().min(1) }).parse(req.body);
      const parsed = await apple.verifyNotification(signedPayload);
      const outcome = parsed.transaction ? iap.applyVerifiedNotification(parsed.transaction) : { applied: 'ignored' as const, accountId: null };
      res.json({ ok: true, notificationType: parsed.notificationType, ...outcome });
    });
  }

  if (notifications?.play) {
    const play = notifications.play;
    const expectedToken = notifications.playRtdnToken;
    app.post('/v1/store/notifications/play', async (req, res) => {
      if (!safeTokenMatch(extractPlayToken(req), expectedToken)) throw new CloudError('CLOUD_SESSION_REQUIRED', 401);
      const rtdn = play.parseRtdn(req.body);
      if (!rtdn) { res.json({ ok: true, applied: 'ignored', accountId: null }); return; }
      const verified = await play.verify({
        store: 'play',
        productId: rtdn.productId,
        transactionId: rtdn.purchaseToken,
        receiptData: rtdn.purchaseToken,
      });
      res.json({ ok: true, ...iap.applyVerifiedNotification(verified) });
    });
  }
}
