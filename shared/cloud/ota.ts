import { z } from 'zod';

export const OTA_SCHEMA = 'heituz.ota.v1' as const;
/** 네이티브 ABI(Swift/Kotlin/Rust/Expo 네이티브 모듈·앱 아이콘)가 바뀔 때만 올린다. */
export const OTA_RUNTIME_VERSION = '1' as const;
/** ECDSA P-256 SPKI DER public key (base64). 비밀키는 개발자 로컬 ~/.config/heituz/ota-signing-key.pem 에만 보관한다. */
export const OTA_PUBLIC_KEY_SPKI_B64 =
  'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAENpmrM6qm5yjRhLDEt4R9vGTjHACPcLUJsPqgFCxFR41yuwYh8rlO6uPOti+Xy1YGMeVjmiAt3tNusmFWooBHWQ==' as const;

export const OTA_PLATFORMS = ['ios', 'android'] as const;
export type OtaPlatform = (typeof OTA_PLATFORMS)[number];
export const otaPlatformSchema = z.enum(OTA_PLATFORMS);

export const OTA_MAX_BUNDLE_BYTES = 32 * 1024 * 1024;
export const OTA_BUNDLE_FILE_RE = /^[0-9a-f]{64}\.hbc$/;

export const otaManifestSchema = z.object({
  schema: z.literal(OTA_SCHEMA),
  platform: otaPlatformSchema,
  runtimeVersion: z.string().regex(/^[0-9A-Za-z._-]{1,32}$/),
  bundleId: z.string().regex(/^[0-9A-Za-z._-]{1,64}$/),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  size: z.number().int().positive().max(OTA_MAX_BUNDLE_BYTES),
  bundlePath: z.string().regex(/^\/v1\/ota\/(ios|android)\/bundles\/[0-9a-f]{64}\.hbc$/),
  publishedAt: z.string().datetime(),
  notes: z.string().max(240).optional(),
  signature: z.string().min(16).max(256),
}).strict();

export type OtaManifest = z.infer<typeof otaManifestSchema>;

/** 전자서명 검증용 정규화 페이로드. Node.js, Android(JCA), iOS(CryptoKit)가 동일한 UTF-8 바이트를 서명·검증한다. */
export function otaCanonicalPayload(manifest: Pick<OtaManifest, 'platform' | 'runtimeVersion' | 'bundleId' | 'sha256' | 'size' | 'publishedAt'>): string {
  return [
    'heituz-ota-v1',
    manifest.platform,
    manifest.runtimeVersion,
    manifest.bundleId,
    manifest.sha256,
    String(manifest.size),
    manifest.publishedAt,
  ].join('\n');
}
