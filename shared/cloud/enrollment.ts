import { z } from 'zod';

export const ENROLLMENT_TEMPLATE_KINDS = ['face_sheet', 'body_sheet', 'style_with_sheet'] as const;
export const enrollmentTemplateKindSchema = z.enum(ENROLLMENT_TEMPLATE_KINDS);
export type EnrollmentTemplateKind = z.infer<typeof enrollmentTemplateKindSchema>;

export const FACE_SHEET_TEMPLATE_ID = 'imggen2.sheet.face' as const;
export const BODY_SHEET_TEMPLATE_ID = 'imggen2.sheet.body' as const;
export const STYLE_WITH_SHEET_TEMPLATE_ID = 'imggen2.style.withSheet' as const;

export const ENROLLMENT_TEMPLATE_IDS = [
  FACE_SHEET_TEMPLATE_ID,
  BODY_SHEET_TEMPLATE_ID,
  STYLE_WITH_SHEET_TEMPLATE_ID,
] as const;
export const enrollmentTemplateIdSchema = z.enum(ENROLLMENT_TEMPLATE_IDS);
export type EnrollmentTemplateId = z.infer<typeof enrollmentTemplateIdSchema>;

// v6: MPW v4.9.4 한·중·일 원어 신호 보강 + 뼈대/피부 다듬기 분리 + 4,500자·600단어(체형 미선택) 및 UTF-8 바이트 5,000 이내 정렬.
export const FACE_SHEET_TEMPLATE_VERSION = 'face-sheet-v6';
// v1·v2는 이미 서버에 저장된 옛 3칸 전신 시트다. 16:9 목 아래 2칸 시트는 v3부터다(v6는 v5 호환 집합 추가).
export const BODY_SHEET_TEMPLATE_VERSION = 'body-sheet-v6';
export const STYLE_WITH_SHEET_TEMPLATE_VERSION = 'style-with-sheet-v2';

export const TEMPLATE_ID_BY_KIND: Readonly<Record<EnrollmentTemplateKind, EnrollmentTemplateId>> = {
  face_sheet: FACE_SHEET_TEMPLATE_ID,
  body_sheet: BODY_SHEET_TEMPLATE_ID,
  style_with_sheet: STYLE_WITH_SHEET_TEMPLATE_ID,
};

export const TEMPLATE_KIND_BY_ID: Readonly<Record<EnrollmentTemplateId, EnrollmentTemplateKind>> = {
  [FACE_SHEET_TEMPLATE_ID]: 'face_sheet',
  [BODY_SHEET_TEMPLATE_ID]: 'body_sheet',
  [STYLE_WITH_SHEET_TEMPLATE_ID]: 'style_with_sheet',
};

export const TEMPLATE_VERSION_BY_KIND: Readonly<Record<EnrollmentTemplateKind, string>> = {
  face_sheet: FACE_SHEET_TEMPLATE_VERSION,
  body_sheet: BODY_SHEET_TEMPLATE_VERSION,
  style_with_sheet: STYLE_WITH_SHEET_TEMPLATE_VERSION,
};

export const ENROLLMENT_MAX_REFERENCE_IMAGES = 3;
export const ENROLLMENT_SHEET_MAX_B64_BYTES = 8_000_000;
export const ENROLLMENT_SHEETS_LIMIT = 10;
export const ENROLLMENT_ATTEMPTS_LIMIT = 6;
export const ENROLLMENT_SHEET_BYTES_TTL_MS = 24 * 60 * 60 * 1000;
export const ENROLLMENT_SHEET_SIZE = 'fal:3:2:1.5K' as const;
/** 체형 시트 v2는 16:9 정면 2칸이다. 얼굴 시트는 3:2 그대로다. */
export const ENROLLMENT_BODY_SHEET_SIZE = 'fal:16:9:1.5K' as const;
export const ENROLLMENT_SHEET_ACCEPTED_SIZES = ['fal:3:2:1.5K', 'fal:2:3:1.5K', 'fal:16:9:1.5K'] as const;

// 다듬기는 두 축이다: 다듬기 정도(외모 미화의 양) × 메이크업. 두 축은 프롬프트의 RETOUCH 줄과 MAKEUP 줄로 따로 나간다.
export const ENROLLMENT_BEAUTY_LEVELS = ['original', 'natural', 'pretty'] as const;
export const enrollmentBeautySchema = z.enum(ENROLLMENT_BEAUTY_LEVELS);
export type EnrollmentBeauty = z.infer<typeof enrollmentBeautySchema>;
export const ENROLLMENT_MAKEUP_MODES = ['keep', 'remove', 'add'] as const;
export const enrollmentMakeupSchema = z.enum(ENROLLMENT_MAKEUP_MODES);
export type EnrollmentMakeup = z.infer<typeof enrollmentMakeupSchema>;

// 옛 앱과 이미 저장된 요청이 보내는 4단계 retouch 값은 읽을 때만 두 축으로 바꾼다. 새 값을 옛 이름으로 부르는 쪽은 없다.
export const LEGACY_RETOUCH_VALUES = ['none', 'bare', 'r1', 'r2'] as const;
export type EnrollmentLegacyRetouch = (typeof LEGACY_RETOUCH_VALUES)[number];
export const LEGACY_RETOUCH_AXES: Readonly<Record<EnrollmentLegacyRetouch, { beauty: EnrollmentBeauty; makeup: EnrollmentMakeup }>> = {
  none: { beauty: 'original', makeup: 'keep' },
  bare: { beauty: 'natural', makeup: 'remove' },
  r1: { beauty: 'natural', makeup: 'keep' },
  r2: { beauty: 'pretty', makeup: 'keep' },
};

export const ENROLLMENT_IDENTITY_FIDELITIES = ['standard', 'strict'] as const;
export const enrollmentIdentityFidelitySchema = z.enum(ENROLLMENT_IDENTITY_FIDELITIES);
export type EnrollmentIdentityFidelity = z.infer<typeof enrollmentIdentityFidelitySchema>;

export const ENROLLMENT_BODY_TYPES = [
  'f_skinny', 'f_slim', 'f_average', 'f_athletic', 'f_glamour', 'f_pear', 'f_chubby', 'f_plus',
  'm_skinny', 'm_slim', 'm_average', 'm_athletic', 'm_muscular', 'm_sturdy', 'm_chubby', 'm_heavy',
] as const;
export const enrollmentBodyTypeSchema = z.enum(ENROLLMENT_BODY_TYPES);
export type EnrollmentBodyType = z.infer<typeof enrollmentBodyTypeSchema>;
export type EnrollmentBodySex = 'f' | 'm';
export const enrollmentBodySex = (build: EnrollmentBodyType): EnrollmentBodySex => (build.startsWith('m_') ? 'm' : 'f');

// 옛 앱 번들은 얼굴 시트 견적에 옛 5단계 이전 체형 키를 항상 보낸다. 거절하면 얼굴 등록이 막히므로 키만 버리고 중립 문장으로 만든다.
const LEGACY_FACE_BUILDS: ReadonlySet<unknown> = new Set([
  'slim', 'average', 'broad_shoulder', 'wide_hip', 'glamorous', 'athletic', 'xnarrow', 'narrow', 'medium', 'wide', 'xwide',
]);
const dropLegacyFaceBuild = (raw: unknown): unknown => {
  if (typeof raw !== 'object' || raw === null || !LEGACY_FACE_BUILDS.has((raw as { build?: unknown }).build)) return raw;
  const { build: _legacy, ...rest } = raw as Record<string, unknown>;
  return rest;
};

// 파싱 결과가 곧 digest의 options다(cloud/enrollment.ts resolveSheetTemplate). 같은 프롬프트가 같은 digest가 되도록 여기서 옛 retouch를 두 축으로 바꾼다.
// retouch와 두 축을 같이 보내면 retouch가 남아 strict 스키마가 거절한다. 대응표는 자기 키로만 조회한다(constructor 같은 값은 거절).
const normalizeFaceSheetOptions = (raw: unknown): unknown => {
  const o = dropLegacyFaceBuild(raw);
  if (typeof o !== 'object' || o === null) return o;
  const { retouch, ...rest } = o as Record<string, unknown>;
  const legacy = typeof retouch === 'string' && Object.hasOwn(LEGACY_RETOUCH_AXES, retouch) && rest.beauty === undefined && rest.makeup === undefined
    ? LEGACY_RETOUCH_AXES[retouch as EnrollmentLegacyRetouch] : undefined;
  return legacy ? { ...rest, ...legacy } : o;
};

export const faceSheetOptionsSchema = z.preprocess(normalizeFaceSheetOptions, z.object({
  beauty: enrollmentBeautySchema,
  makeup: enrollmentMakeupSchema,
  fidelity: enrollmentIdentityFidelitySchema.optional(),
  build: enrollmentBodyTypeSchema.optional(),
}).strict());
export type FaceSheetOptions = z.infer<typeof faceSheetOptionsSchema>;

export const bodySheetOptionsSchema = z.object({
  build: enrollmentBodyTypeSchema,
}).strict();
export type BodySheetOptions = z.infer<typeof bodySheetOptionsSchema>;

export const styleIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);

export const styleWithSheetOptionsSchema = z.object({
  styleId: styleIdSchema,
  sheetId: z.string().min(1).max(128),
}).strict();
export type StyleWithSheetOptions = z.infer<typeof styleWithSheetOptionsSchema>;

export const enrollmentImageRefSchema = z.object({
  b64: z.string().min(1).max(1_000_000).regex(/^[A-Za-z0-9+/]+={0,2}$/),
}).strict();
export type EnrollmentImageRef = z.infer<typeof enrollmentImageRefSchema>;

export const enrollmentSheetRefSchema = z.object({
  b64: z.string().min(1).max(ENROLLMENT_SHEET_MAX_B64_BYTES).regex(/^[A-Za-z0-9+/]+={0,2}$/),
}).strict();
export type EnrollmentSheetRef = z.infer<typeof enrollmentSheetRefSchema>;

export const enrollmentSheetImagesSchema = z.array(enrollmentImageRefSchema)
  .min(1)
  .max(ENROLLMENT_MAX_REFERENCE_IMAGES);

export const enrollmentSingleImageSchema = z.array(enrollmentImageRefSchema).length(1);

export const faceSheetTemplateInputSchema = z.object({
  kind: z.literal('image'),
  modelId: z.enum(['seedream-5-5']),
  size: z.enum(ENROLLMENT_SHEET_ACCEPTED_SIZES),
  quality: z.literal('high'),
  format: z.literal('png'),
  template: z.object({
    id: z.enum([FACE_SHEET_TEMPLATE_ID, 'face_sheet']),
    options: faceSheetOptionsSchema,
  }).strict(),
  images: enrollmentSheetImagesSchema,
}).strict();

export const bodySheetTemplateInputSchema = z.object({
  kind: z.literal('image'),
  modelId: z.enum(['seedream-5-5']),
  size: z.enum(ENROLLMENT_SHEET_ACCEPTED_SIZES),
  quality: z.literal('high'),
  format: z.literal('png'),
  template: z.object({
    id: z.enum([BODY_SHEET_TEMPLATE_ID, 'body_sheet']),
    options: bodySheetOptionsSchema,
    sourceSheetId: z.string().min(1).max(128),
  }).strict(),
  images: z.array(enrollmentSheetRefSchema).min(1).max(ENROLLMENT_MAX_REFERENCE_IMAGES),
}).strict();

export const styleWithSheetTemplateInputSchema = z.object({
  kind: z.literal('image'),
  modelId: z.enum(['seedream-5-5']),
  size: z.string().max(64),
  quality: z.enum(['low', 'medium', 'high']),
  format: z.enum(['png', 'jpeg', 'webp']),
  template: z.object({
    id: z.enum([STYLE_WITH_SHEET_TEMPLATE_ID, 'style_with_sheet']),
    styleId: styleIdSchema,
    sheetId: z.string().min(1).max(128),
  }).strict(),
  images: z.array(enrollmentSheetRefSchema).length(1),
}).strict();

export const cloudTemplatedImageInputSchema = z.union([
  faceSheetTemplateInputSchema,
  bodySheetTemplateInputSchema,
  styleWithSheetTemplateInputSchema,
]);
export type CloudTemplatedImageInput = z.infer<typeof cloudTemplatedImageInputSchema>;

export const cloudTemplatedJobRequestSchema = z.object({
  clientAttemptId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  quoteId: z.string(),
  input: cloudTemplatedImageInputSchema,
  skipTrial: z.boolean().optional(),
}).strict();
export type CloudTemplatedJobRequest = z.infer<typeof cloudTemplatedJobRequestSchema>;

export const enrollmentSheetKindSchema = z.enum(['face_sheet', 'body_sheet']);
export type EnrollmentSheetKind = z.infer<typeof enrollmentSheetKindSchema>;

export const enrollmentModerationResultSchema = z.enum(['allow', 'reject', 'error']);
export type EnrollmentModerationResult = z.infer<typeof enrollmentModerationResultSchema>;

export const enrollmentSheetMetadataSchema = z.object({
  id: z.string().min(1),
  accountId: z.string().min(1),
  kind: enrollmentSheetKindSchema,
  templateVersion: z.string().min(1),
  resultHash: z.string().regex(/^[0-9a-f]{64}$/),
  moderationResult: enrollmentModerationResultSchema,
  minorRisk: z.boolean(),
  createdAt: z.number(),
  expiresAt: z.number(),
  downloadedAt: z.number().optional(),
}).strict();
export type EnrollmentSheetMetadata = z.infer<typeof enrollmentSheetMetadataSchema>;

export const enrollmentAllowanceSummarySchema = z.object({
  sheetsUsed: z.number().int().nonnegative(),
  sheetsLimit: z.number().int().positive(),
  attemptsUsed: z.number().int().nonnegative(),
  attemptsLimit: z.number().int().positive(),
  remainingSheets: z.number().int().nonnegative(),
  remainingAttempts: z.number().int().nonnegative(),
}).strict();
export type EnrollmentAllowanceSummary = z.infer<typeof enrollmentAllowanceSummarySchema>;

export const enrollmentAllowanceResponseSchema = enrollmentAllowanceSummarySchema.extend({
  sheets: z.array(enrollmentSheetMetadataSchema),
}).strict();
export type EnrollmentAllowanceResponse = z.infer<typeof enrollmentAllowanceResponseSchema>;

export const enrollmentAckResponseSchema = z.object({
  deleted: z.literal(true),
  sheetId: z.string().min(1),
  downloadedAt: z.number(),
}).strict();

export const enrollmentDeleteResponseSchema = z.object({
  deleted: z.literal(true),
  deletedSheets: z.number().int().nonnegative(),
  deletedBytes: z.number().int().nonnegative(),
}).strict();
