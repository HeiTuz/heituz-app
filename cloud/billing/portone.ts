import type { BillingProvider, ProviderPayment, RegistrationResult, WebhookEvent } from '../billingProvider.js';
import { CloudError } from '../errors.js';

/** PortOne V2 adapter placeholder. It deliberately has no network implementation. */
export class PortOneBilling implements BillingProvider {
  readonly name = 'portone';

  // Confirm the official PortOne V2 API before implementing this method.
  async createRegistration(_input: { accountId: string; enrollmentId: string }): Promise<{ registrationId: string; checkoutUrl: string }> {
    throw new CloudError('BILLING_NOT_CONFIGURED', 503);
  }

  // Confirm the official PortOne V2 API before implementing this method.
  async resolveRegistration(_registrationId: string): Promise<RegistrationResult> {
    throw new CloudError('BILLING_NOT_CONFIGURED', 503);
  }

  // Confirm the official PortOne V2 API before implementing this method.
  async charge(_input: { paymentId: string; billingKeyRef: string; amountKrw: number; orderName: string }): Promise<ProviderPayment> {
    throw new CloudError('BILLING_NOT_CONFIGURED', 503);
  }

  // Confirm the official PortOne V2 API before implementing this method.
  async getPayment(_paymentId: string): Promise<ProviderPayment | null> {
    throw new CloudError('BILLING_NOT_CONFIGURED', 503);
  }

  // Confirm the official PortOne V2 API before implementing this method.
  async refund(_input: { paymentId: string; reason: string }): Promise<ProviderPayment> {
    throw new CloudError('BILLING_NOT_CONFIGURED', 503);
  }

  // Confirm the official PortOne V2 API before implementing this method.
  async deleteBillingKey(_billingKeyRef: string): Promise<void> {
    throw new CloudError('BILLING_NOT_CONFIGURED', 503);
  }

  // Confirm the official PortOne V2 API and webhook signature contract before implementing this method.
  verifyWebhook(_headers: Readonly<Record<string, string | undefined>>, _rawBody: Buffer): WebhookEvent {
    throw new CloudError('BILLING_NOT_CONFIGURED', 503);
  }
}
