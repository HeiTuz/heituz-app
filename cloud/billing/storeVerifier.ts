import type { StoreChannel } from '../../shared/cloud/storeCatalog.js';
import { CloudError } from '../errors.js';

export type VerifiedTransactionStatus = 'purchased' | 'renewed' | 'refunded' | 'revoked' | 'expired';

export interface StoreVerifyInput {
  readonly store: StoreChannel;
  readonly productId: string;
  readonly transactionId: string;
  readonly receiptData: string;
}

export interface VerifiedStoreTransaction {
  readonly store: StoreChannel;
  readonly productId: string;
  readonly transactionId: string;
  readonly originalTransactionId: string;
  readonly status: VerifiedTransactionStatus;
  readonly purchasedAt: number;
  readonly expiresAt: number | null;
  readonly environment: 'sandbox' | 'production';
}

export interface StoreReceiptVerifier {
  verify(input: StoreVerifyInput): Promise<VerifiedStoreTransaction>;
}

/**
 * 스토어 영수증 검증기 미설정 시 fail-closed.
 * Apple App Store Server API / Google Play Developer API 자격 증명이 연결되기 전까지 거절한다.
 */
export function createUnconfiguredStoreVerifier(): StoreReceiptVerifier {
  return {
    async verify(): Promise<never> {
      throw new CloudError('STORE_VERIFIER_NOT_CONFIGURED', 503);
    },
  };
}
