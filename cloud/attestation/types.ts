import { z } from 'zod';
import { CloudError } from '../errors.js';

export const attestPlatformSchema = z.enum(['ios', 'android']);
export type AttestPlatform = z.infer<typeof attestPlatformSchema>;

export const deviceCheckBitsSchema = z.object({
  dailyFreeUsed: z.boolean(),
  enrollmentExhausted: z.boolean(),
}).strict();
export type DeviceCheckBits = z.infer<typeof deviceCheckBitsSchema>;

/** Q68: DeviceCheck 2-bit allocation (bit0 = dailyFreeUsed, bit1 = enrollmentExhausted). */
export function toDeviceCheckBits(bits: DeviceCheckBits): { readonly bit0: boolean; readonly bit1: boolean } {
  return { bit0: bits.dailyFreeUsed, bit1: bits.enrollmentExhausted };
}

export function fromDeviceCheckBits(raw: { readonly bit0: boolean; readonly bit1: boolean }): DeviceCheckBits {
  return { dailyFreeUsed: Boolean(raw.bit0), enrollmentExhausted: Boolean(raw.bit1) };
}

export const attestChallengeRequestSchema = z.object({
  platform: attestPlatformSchema,
}).strict();

export const attestVerifyRequestSchema = z.object({
  platform: attestPlatformSchema,
  challengeId: z.string().min(1),
  keyId: z.string().min(1).optional(),
  attestationObject: z.string().min(1).optional(),
  assertion: z.string().min(1).optional(),
  integrityToken: z.string().min(1).optional(),
  deviceCheckToken: z.string().min(1).optional(),
  clientData: z.string().min(1).optional(),
}).strict();
export type AttestVerifyRequest = z.infer<typeof attestVerifyRequestSchema>;

export interface DeviceAttestationVerifyInput {
  readonly platform: AttestPlatform;
  readonly challenge: string;
  readonly accountId: string;
  readonly keyId?: string | undefined;
  readonly attestationObject?: string | undefined;
  readonly assertion?: string | undefined;
  readonly integrityToken?: string | undefined;
  readonly deviceCheckToken?: string | undefined;
  readonly clientData?: string | undefined;
  readonly existingPublicKeyPem?: string | undefined;
  readonly previousSignCount?: number | undefined;
}

export interface VerifiedDeviceAttestation {
  readonly platform: AttestPlatform;
  readonly deviceKey: string;
  readonly publicKeyPem?: string | undefined;
  readonly signCount?: number | undefined;
  readonly bits?: DeviceCheckBits | undefined;
  readonly environment: 'production' | 'sandbox';
}

export interface DeviceAttestationVerifier {
  verify(input: DeviceAttestationVerifyInput): Promise<VerifiedDeviceAttestation>;
  updateBits?(input: { platform: AttestPlatform; deviceCheckToken: string; bits: DeviceCheckBits }): Promise<void>;
}

export function createUnconfiguredDeviceVerifier(): DeviceAttestationVerifier {
  return {
    async verify() {
      throw new CloudError('DEVICE_ATTESTATION_NOT_CONFIGURED', 503);
    },
  };
}

export function createCompositeDeviceVerifier(verifiers: {
  readonly ios?: DeviceAttestationVerifier | undefined;
  readonly android?: DeviceAttestationVerifier | undefined;
}): DeviceAttestationVerifier {
  const pick = (platform: AttestPlatform): DeviceAttestationVerifier => {
    const target = platform === 'ios' ? verifiers.ios : verifiers.android;
    if (!target) throw new CloudError('DEVICE_ATTESTATION_NOT_CONFIGURED', 503);
    return target;
  };
  return {
    verify(input) {
      return pick(input.platform).verify(input);
    },
    async updateBits(input) {
      const target = pick(input.platform);
      if (target.updateBits) await target.updateBits(input);
    },
  };
}
