import { CloudError } from '../errors.js';
import type { StoreReceiptVerifier, StoreVerifyInput } from './storeVerifier.js';

export function createCompositeStoreVerifier(verifiers: {
  readonly apple?: StoreReceiptVerifier;
  readonly play?: StoreReceiptVerifier;
}): StoreReceiptVerifier {
  return {
    async verify(input: StoreVerifyInput) {
      const target = input.store === 'app_store' ? verifiers.apple : verifiers.play;
      if (!target) throw new CloudError('STORE_VERIFIER_NOT_CONFIGURED', 503);
      return target.verify(input);
    },
  };
}
