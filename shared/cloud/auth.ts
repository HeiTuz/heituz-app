import { z } from 'zod';

export const clientPlatformSchema = z.enum(['ios', 'android', 'desktop']);
export type ClientPlatform = z.infer<typeof clientPlatformSchema>;

export const authProviderSchema = z.enum(['google', 'apple']);
export type AuthProvider = z.infer<typeof authProviderSchema>;

export const authStartSchema = z.object({
  redirectUri: z.string().url(),
  codeChallenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  provider: authProviderSchema.optional(),
  platform: clientPlatformSchema.optional(),
}).strict();
export const authFinishSchema = z.object({
  state: z.string().min(32).max(128),
  code: z.string().min(1).max(4096),
  codeVerifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),
}).strict();
export const authNativeSchema = z.object({
  provider: authProviderSchema,
  idToken: z.string().min(1).max(8192),
  nonce: z.string().min(1).max(512).optional(),
  platform: clientPlatformSchema.default('desktop'),
}).strict();
export const authStartResponseSchema = z.object({ authorizationUrl: z.string().url(), state: z.string() });
export const deviceSessionSchema = z.object({
  accountId: z.string(), token: z.string(), expiresAt: z.number().int(),
  platform: clientPlatformSchema.optional(),
});
export type DeviceSession = z.infer<typeof deviceSessionSchema>;
