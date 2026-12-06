import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { sha256Base64 } from '../lib/engine/hash.js';
import {
  cloudTemplatedImageInputSchema,
  STYLE_WITH_SHEET_TEMPLATE_VERSION,
  type CloudTemplatedImageInput,
  type EnrollmentBodyType,
  type EnrollmentImageRef,
  type EnrollmentBeauty,
  type EnrollmentLegacyRetouch,
  type EnrollmentMakeup,
  type EnrollmentSheetKind,
  type EnrollmentSheetMetadata,
  type EnrollmentTemplateId,
  type EnrollmentTemplateKind,
} from '../shared/cloud/enrollment.js';
import type { CloudImageInput } from '../shared/cloud/jobs.js';
import {
  ackSheetDownload,
  claimEnrollmentAttempt,
  deleteEnrollment,
  ENROLLMENT_ALLOWANCE_SCOPE,
  ENROLLMENT_SHEET_BYTES_SCOPE,
  ENROLLMENT_SHEET_SCOPE,
  getEnrollmentAllowance,
  getEnrollmentSheet,
  listEnrollmentSheets,
  readEnrollmentSheetBytes,
  saveEnrollmentSheet,
  sweepExpiredSheetBytes,
  verifySheetForStyle,
} from './enrollmentStore.js';
import {
  buildBodySheetPrompt,
  buildFaceSheetPrompt,
  buildStyleWithSheetPrompt,
  enrollmentTemplateDigest,
  resolveEnrollmentTemplateKind,
  type BuiltEnrollmentTemplate,
} from './enrollmentTemplates.js';
import { CloudError } from './errors.js';
import {
  buildModerationRecord,
  createFailClosedModerationPort,
  enforceModeration,
  hashModerationImages,
  runInputModeration,
  runOutputModeration,
  type ModerationPort,
  type ModerationRecord,
} from './moderation.js';
import type { CloudStore } from './store.js';

export {
  ackSheetDownload,
  claimEnrollmentAttempt,
  deleteEnrollment,
  ENROLLMENT_ALLOWANCE_SCOPE,
  ENROLLMENT_SHEET_BYTES_SCOPE,
  ENROLLMENT_SHEET_SCOPE,
  getEnrollmentAllowance,
  getEnrollmentSheet,
  listEnrollmentSheets,
  readEnrollmentSheetBytes,
  saveEnrollmentSheet,
  sweepExpiredSheetBytes,
  verifySheetForStyle,
};

export interface StyleLookupItem {
  readonly prompt: string;
  readonly people?: number | null | undefined;
}

export type StylePromptResolver = (
  styleId: string,
) => Promise<string | StyleLookupItem | null | undefined> | string | StyleLookupItem | null | undefined;

export type SheetGenerator = (input: {
  readonly kind: EnrollmentSheetKind;
  readonly prompt: string;
  readonly size: string;
  readonly quality: 'high';
  readonly format: 'png';
  readonly images: readonly EnrollmentImageRef[];
  readonly accountId: string;
  readonly sheetId: string;
}) => Promise<{ readonly bytes: Uint8Array; readonly contentType: string; readonly imageUrl?: string }>;

export interface EnrollmentServiceDeps {
  readonly store: CloudStore;
  readonly moderation?: ModerationPort | undefined;
  readonly now?: (() => number) | undefined;
  readonly resolveStylePrompt?: StylePromptResolver | undefined;
  readonly generator?: SheetGenerator | undefined;
}

export type CreateSheetRequest =
  | {
    readonly kind: 'face_sheet';
    // 두 축, 또는 옛 retouch 한 값. 어느 쪽이든 faceSheetOptionsSchema가 같은 두 축으로 읽는다.
    readonly options: ({ readonly beauty: EnrollmentBeauty; readonly makeup: EnrollmentMakeup } | { readonly retouch: EnrollmentLegacyRetouch }) & {
      readonly fidelity?: 'standard' | 'strict' | undefined;
    };
    readonly images: readonly EnrollmentImageRef[];
    readonly size?: string;
    readonly quality?: string;
    readonly format?: string;
  }
  | {
    readonly kind: 'body_sheet';
    readonly options: { readonly build: EnrollmentBodyType };
    readonly sourceSheetId?: string;
    readonly images: readonly EnrollmentImageRef[];
    readonly size?: string;
    readonly quality?: string;
    readonly format?: string;
  };

export interface ModerationGateOutcome {
  readonly allowed: boolean;
  readonly minorRisk: boolean;
  readonly code?: 'CONTENT_POLICY_REJECTED' | 'MODERATION_UNAVAILABLE' | 'MINOR_RISK_BODY_BLOCKED';
  readonly status?: number;
  readonly record: ModerationRecord;
}

export interface ResolvedTemplateJob {
  readonly kind: EnrollmentTemplateKind;
  readonly templateId: EnrollmentTemplateId;
  readonly templateVersion: string;
  readonly isSheet: boolean;
  readonly concreteInput: CloudImageInput;
  readonly digest: string;
  readonly sourceSheetId?: string;
  readonly sheetId?: string;
  readonly presetId?: string;
}

export function assertBodySheetEligible(
  store: CloudStore,
  accountId: string,
  sourceSheetId?: string,
  images?: readonly EnrollmentImageRef[],
): void {
  const faceSheets = listEnrollmentSheets(store, accountId).filter(sheet => sheet.kind === 'face_sheet');
  if (faceSheets.some(sheet => sheet.minorRisk)) {
    throw new CloudError('MINOR_RISK_BODY_BLOCKED', 403);
  }
  if (!sourceSheetId) return;
  const source = getEnrollmentSheet(store, accountId, sourceSheetId);
  if (!source || source.kind !== 'face_sheet') {
    throw new CloudError('ENROLLMENT_SOURCE_SHEET_INVALID', 400);
  }
  if (source.minorRisk) throw new CloudError('MINOR_RISK_BODY_BLOCKED', 403);
  if (source.moderationResult !== 'allow') throw new CloudError('CONTENT_POLICY_REJECTED', 403);
  if (images && (!images[0] || sha256Base64(images[0].b64) !== source.resultHash)) {
    throw new CloudError('ENROLLMENT_SHEET_HASH_MISMATCH', 400);
  }
}

function blockedOutcome(
  kind: EnrollmentTemplateKind,
  decisionOutcome: 'allow' | 'reject' | 'error',
  enforcementCode: 'CONTENT_POLICY_REJECTED' | 'MODERATION_UNAVAILABLE',
  minorRisk: boolean,
  record: ModerationRecord,
): ModerationGateOutcome {
  const minorBlock = kind === 'body_sheet' && minorRisk && decisionOutcome === 'allow';
  return {
    allowed: false,
    minorRisk,
    code: minorBlock ? 'MINOR_RISK_BODY_BLOCKED' : enforcementCode,
    status: enforcementCode === 'MODERATION_UNAVAILABLE' ? 503 : 403,
    record: { ...record, minorRisk },
  };
}

export async function moderateEnrollmentInputPerCut(
  moderation: ModerationPort,
  params: {
    readonly kind: EnrollmentTemplateKind;
    readonly prompt: string;
    readonly images: readonly EnrollmentImageRef[];
    readonly accountId: string;
    readonly jobId: string;
    readonly now: () => number;
  },
): Promise<ModerationGateOutcome> {
  const hashes = hashModerationImages(params.images);
  let anyMinorRisk = false;
  let lastRecord: ModerationRecord = {
    outcome: 'allow',
    scene: 'social',
    checkedAt: params.now(),
    minorRisk: false,
    imageHashes: hashes,
  };
  for (const image of params.images) {
    const decision = await runInputModeration(moderation, {
      prompt: params.prompt,
      images: [image],
      accountId: params.accountId,
      jobId: params.jobId,
    }, params.now);
    const enforcement = enforceModeration(decision, { rejectMinorRisk: params.kind === 'body_sheet' });
    anyMinorRisk = anyMinorRisk || enforcement.minorRisk;
    lastRecord = buildModerationRecord(decision, hashes, params.now());
    if ('code' in enforcement) {
      return blockedOutcome(params.kind, decision.outcome, enforcement.code, anyMinorRisk, lastRecord);
    }
  }
  return { allowed: true, minorRisk: anyMinorRisk, record: { ...lastRecord, minorRisk: anyMinorRisk } };
}

export async function moderateEnrollmentOutput(
  moderation: ModerationPort,
  params: {
    readonly kind: EnrollmentSheetKind;
    readonly bytes: Uint8Array;
    readonly contentType: string;
    readonly imageUrl?: string | undefined;
    readonly accountId: string;
    readonly jobId: string;
    readonly now: () => number;
  },
): Promise<ModerationGateOutcome> {
  const decision = await runOutputModeration(moderation, {
    bytes: params.bytes,
    contentType: params.contentType,
    ...(params.imageUrl ? { imageUrl: params.imageUrl } : {}),
    accountId: params.accountId,
    jobId: params.jobId,
  }, params.now);
  const enforcement = enforceModeration(decision, { rejectMinorRisk: params.kind === 'body_sheet' });
  const record = buildModerationRecord(decision, [sha256Base64(Buffer.from(params.bytes).toString('base64'))], params.now());
  if (!('code' in enforcement)) return { allowed: true, minorRisk: enforcement.minorRisk, record };
  return blockedOutcome(params.kind, decision.outcome, enforcement.code, enforcement.minorRisk, record);
}

async function resolveStyleText(resolver: StylePromptResolver | undefined, styleId: string): Promise<string> {
  if (!resolver) throw new CloudError('CLOUD_STYLE_CATALOG_UNAVAILABLE', 503);
  const item = await resolver(styleId);
  if (!item) throw new CloudError('CLOUD_STYLE_NOT_FOUND', 404);
  if (typeof item === 'string') return item;
  if (item.people !== undefined && item.people !== null && item.people !== 1) {
    throw new CloudError('CLOUD_STYLE_MULTI_PERSON_UNSUPPORTED', 400);
  }
  return item.prompt;
}

function buildConcreteInput(
  built: BuiltEnrollmentTemplate,
  images: readonly EnrollmentImageRef[],
): CloudImageInput {
  return {
    kind: 'image',
    modelId: 'seedream-5-5',
    prompt: built.prompt,
    size: built.size,
    quality: built.quality,
    format: built.format,
    images: images.map(img => ({ b64: img.b64 })),
  };
}

function resolveSheetTemplate(
  store: CloudStore,
  accountId: string,
  input: Extract<CloudTemplatedImageInput, { template: { id: 'imggen2.sheet.face' | 'face_sheet' | 'imggen2.sheet.body' | 'body_sheet' } }>,
): ResolvedTemplateJob {
  const kind = resolveEnrollmentTemplateKind(input.template.id) as EnrollmentSheetKind;
  const spec = { size: input.size, quality: input.quality, format: input.format };
  if (kind === 'face_sheet') {
    const face = input as Extract<CloudTemplatedImageInput, { template: { id: 'imggen2.sheet.face' | 'face_sheet' } }>;
    const built = buildFaceSheetPrompt(face.template.options, face.images.length, spec);
    const digest = enrollmentTemplateDigest({
      kind, templateVersion: built.templateVersion, options: face.template.options,
      size: built.size, quality: built.quality, format: built.format, images: face.images,
    });
    return { kind, templateId: built.templateId, templateVersion: built.templateVersion, isSheet: true, concreteInput: buildConcreteInput(built, face.images), digest };
  }
  const body = input as Extract<CloudTemplatedImageInput, { template: { id: 'imggen2.sheet.body' | 'body_sheet' } }>;
  assertBodySheetEligible(store, accountId, body.template.sourceSheetId, body.images);
  const built = buildBodySheetPrompt(body.template.options, body.images.length, spec);
  const digest = enrollmentTemplateDigest({
    kind, templateVersion: built.templateVersion, options: body.template.options,
    sourceSheetId: body.template.sourceSheetId, size: built.size, quality: built.quality, format: built.format, images: body.images,
  });
  return {
    kind, templateId: built.templateId, templateVersion: built.templateVersion, isSheet: true,
    concreteInput: buildConcreteInput(built, body.images), digest, sourceSheetId: body.template.sourceSheetId,
  };
}

async function resolveTemplatedInputImpl(
  deps: EnrollmentServiceDeps,
  accountId: string,
  raw: unknown,
): Promise<ResolvedTemplateJob> {
  const parsed = cloudTemplatedImageInputSchema.safeParse(raw);
  if (!parsed.success) throw new CloudError('CLOUD_TEMPLATE_OPTION_INVALID', 400);
  const input = parsed.data;
  const kind = resolveEnrollmentTemplateKind(input.template.id);
  if (kind === 'face_sheet' || kind === 'body_sheet') {
    return resolveSheetTemplate(deps.store, accountId, input as Extract<CloudTemplatedImageInput, { template: { id: 'imggen2.sheet.face' | 'face_sheet' | 'imggen2.sheet.body' | 'body_sheet' } }>);
  }
  const styleInput = input as Extract<CloudTemplatedImageInput, { template: { id: 'imggen2.style.withSheet' | 'style_with_sheet' } }>;
  const sheet = verifySheetForStyle(deps.store, accountId, styleInput.template.sheetId, sha256Base64(styleInput.images[0]!.b64));
  const stylePrompt = await resolveStyleText(deps.resolveStylePrompt, styleInput.template.styleId);
  const built = buildStyleWithSheetPrompt({
    stylePrompt, sheetKind: sheet.kind, sheetTemplateVersion: sheet.templateVersion,
    imageCount: styleInput.images.length, size: styleInput.size, quality: styleInput.quality, format: styleInput.format,
  });
  const digest = enrollmentTemplateDigest({
    kind: 'style_with_sheet', templateVersion: built.templateVersion, sheetTemplateVersion: sheet.templateVersion,
    styleId: styleInput.template.styleId, stylePrompt, sheetId: sheet.id,
    size: built.size, quality: built.quality, format: built.format, images: styleInput.images,
  });
  return {
    kind: 'style_with_sheet', templateId: built.templateId, templateVersion: built.templateVersion,
    isSheet: false, concreteInput: buildConcreteInput(built, styleInput.images), digest, sheetId: sheet.id,
    presetId: styleInput.template.styleId,
  };
}

async function prepareStyleWithSheetImpl(
  deps: EnrollmentServiceDeps,
  accountId: string,
  params: {
    readonly sheetId: string; readonly expectedHash: string; readonly styleId?: string; readonly stylePrompt?: string;
    readonly size?: string; readonly quality?: 'low' | 'medium' | 'high'; readonly format?: 'png' | 'jpeg' | 'webp';
  },
) {
  const sheet = verifySheetForStyle(deps.store, accountId, params.sheetId, params.expectedHash);
  const stylePrompt = params.stylePrompt !== undefined ? params.stylePrompt : await resolveStyleText(deps.resolveStylePrompt, params.styleId ?? '');
  const built = buildStyleWithSheetPrompt({
    stylePrompt, sheetKind: sheet.kind, sheetTemplateVersion: sheet.templateVersion, imageCount: 1,
    ...(params.size !== undefined ? { size: params.size } : {}),
    ...(params.quality !== undefined ? { quality: params.quality } : {}),
    ...(params.format !== undefined ? { format: params.format } : {}),
  });
  const digest = enrollmentTemplateDigest({
    kind: 'style_with_sheet', templateVersion: STYLE_WITH_SHEET_TEMPLATE_VERSION, sheetTemplateVersion: sheet.templateVersion,
    ...(params.styleId ? { styleId: params.styleId } : {}), stylePrompt, sheetId: sheet.id,
    size: built.size, quality: built.quality, format: built.format, images: [],
  });
  return { ...built, sheet, digest };
}

async function createSheetImpl(
  deps: EnrollmentServiceDeps,
  moderation: ModerationPort,
  now: () => number,
  accountId: string,
  request: CreateSheetRequest,
): Promise<{ readonly sheet: EnrollmentSheetMetadata; readonly bytes: Uint8Array; readonly contentType: string }> {
  const spec = {
    ...(request.size !== undefined ? { size: request.size } : {}),
    ...(request.quality !== undefined ? { quality: request.quality } : {}),
    ...(request.format !== undefined ? { format: request.format } : {}),
  };
  const built = request.kind === 'face_sheet'
    ? buildFaceSheetPrompt(request.options, request.images.length, spec)
    : buildBodySheetPrompt(request.options, request.images.length, spec);
  const allowance = getEnrollmentAllowance(deps.store, accountId);
  if (allowance.remainingSheets <= 0) throw new CloudError('ENROLLMENT_SHEET_LIMIT_EXCEEDED', 429);
  if (allowance.remainingAttempts <= 0) throw new CloudError('ENROLLMENT_ATTEMPT_LIMIT_EXCEEDED', 429);
  if (request.kind === 'body_sheet') assertBodySheetEligible(deps.store, accountId, request.sourceSheetId, request.images);
  const sheetId = randomUUID();
  deps.store.insert('enrollment-direct', sheetId, { accountId, claimed: false });
  function requireSlot() {
    if (!deps.store.get('enrollment-direct', sheetId, z.unknown())) throw new CloudError('ENROLLMENT_CANCELED', 409);
  }
  try {
    const inputGate = await moderateEnrollmentInputPerCut(moderation, {
      kind: request.kind, prompt: built.prompt, images: request.images, accountId, jobId: sheetId, now,
    });
    if (!inputGate.allowed) throw new CloudError(inputGate.code ?? 'CONTENT_POLICY_REJECTED', inputGate.status ?? 403);
    deps.store.transaction(() => {
      requireSlot();
      claimEnrollmentAttempt(deps.store, accountId, now(), true);
      deps.store.put('enrollment-direct', sheetId, { accountId, claimed: true });
    });
    if (!deps.generator) throw new CloudError('ENROLLMENT_GENERATOR_UNCONFIGURED', 503);
    const generated = await deps.generator({
      kind: request.kind, prompt: built.prompt, size: built.size, quality: 'high', format: 'png',
      images: request.images, accountId, sheetId,
    });
    const outputGate = await moderateEnrollmentOutput(moderation, {
      kind: request.kind, bytes: generated.bytes, contentType: generated.contentType,
      imageUrl: generated.imageUrl, accountId, jobId: sheetId, now,
    });
    if (!outputGate.allowed) throw new CloudError(outputGate.code ?? 'CONTENT_POLICY_REJECTED', outputGate.status ?? 403);
    const sheet = deps.store.transaction(() => {
      requireSlot();
      return saveEnrollmentSheet(deps.store, {
        sheetId, accountId, kind: request.kind, templateVersion: built.templateVersion,
        bytes: generated.bytes, contentType: generated.contentType, moderationResult: 'allow',
        minorRisk: inputGate.minorRisk || outputGate.minorRisk, nowMs: now(),
      });
    });
    return { sheet, bytes: generated.bytes, contentType: generated.contentType };
  } finally { deps.store.remove('enrollment-direct', sheetId); }
}

export function createEnrollmentService(deps: EnrollmentServiceDeps) {
  const now = deps.now ?? Date.now;
  const moderation = deps.moderation ?? createFailClosedModerationPort('Enrollment moderation is not configured', 'social', now);
  return {
    getAllowance: (accountId: string) => getEnrollmentAllowance(deps.store, accountId),
    allowanceStatus: (accountId: string) => ({
      ...getEnrollmentAllowance(deps.store, accountId),
      sheets: listEnrollmentSheets(deps.store, accountId),
    }),
    listSheets: (accountId: string) => listEnrollmentSheets(deps.store, accountId),
    getSheet: (accountId: string, sheetId: string) => getEnrollmentSheet(deps.store, accountId, sheetId),
    readSheetBytes: (accountId: string, sheetId: string) => readEnrollmentSheetBytes(deps.store, accountId, sheetId, now()),
    ackSheetDownload: (accountId: string, sheetId: string) => ackSheetDownload(deps.store, accountId, sheetId, now()),
    sweepExpiredSheetBytes: (atMs?: number) => sweepExpiredSheetBytes(deps.store, atMs ?? now()),
    deleteEnrollment: (accountId: string) => deleteEnrollment(deps.store, accountId),
    verifySheetForStyle: (accountId: string, sheetId: string, expectedHash: string) => verifySheetForStyle(deps.store, accountId, sheetId, expectedHash),
    resolveTemplatedInput: (accountId: string, raw: unknown) => resolveTemplatedInputImpl(deps, accountId, raw),
    prepareStyleWithSheet: (accountId: string, params: Parameters<typeof prepareStyleWithSheetImpl>[2]) =>
      prepareStyleWithSheetImpl(deps, accountId, params),
    createSheet: (accountId: string, request: CreateSheetRequest) => createSheetImpl(deps, moderation, now, accountId, request),
  };
}
export type CloudEnrollmentService = ReturnType<typeof createEnrollmentService>;
