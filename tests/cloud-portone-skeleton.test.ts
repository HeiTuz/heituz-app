import assert from 'node:assert/strict';
import test from 'node:test';
import { PortOneBilling } from '../cloud/billing/portone.js';
import { CloudError } from '../cloud/errors.js';

test('PortOne billing methods fail closed until configured', async () => {
  const provider = new PortOneBilling();
  const operations: Array<() => unknown> = [
    () => provider.createRegistration({ accountId: 'account', enrollmentId: 'enrollment' }),
    () => provider.resolveRegistration('registration'),
    () => provider.charge({ paymentId: 'payment', billingKeyRef: 'key', amountKrw: 100, orderName: 'test' }),
    () => provider.getPayment('payment'),
    () => provider.refund({ paymentId: 'payment', reason: 'test' }),
    () => provider.deleteBillingKey('key'),
    () => provider.verifyWebhook({}, Buffer.from('{}')),
  ];

  for (const operation of operations) {
    await assert.rejects(Promise.resolve().then(operation), (error: unknown) => {
      assert.ok(error instanceof CloudError);
      assert.equal(error.code, 'BILLING_NOT_CONFIGURED');
      assert.equal(error.status, 503);
      return true;
    });
  }
});
