import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import sharp from 'sharp';
import { z } from 'zod';
import { backupCloudDb } from '../cloud/backup.ts';
import { verifyCloudBackup } from '../cloud/backupVerify.ts';
import { deleteAccount } from '../cloud/accountDeletion.ts';
import {
  ackSheetDownload, createEnrollmentService, deleteEnrollment, ENROLLMENT_ALLOWANCE_SCOPE,
  ENROLLMENT_SHEET_BYTES_SCOPE, ENROLLMENT_SHEET_SCOPE, getEnrollmentAllowance,
  readEnrollmentSheetBytes, sweepExpiredSheetBytes, verifySheetForStyle,
} from '../cloud/enrollment.ts';
import { buildBodySheetPrompt, buildFaceSheetPrompt, buildStyleWithSheetPrompt, enrollmentTemplateDigest } from '../cloud/enrollmentTemplates.ts';
import { saveEnrollmentSheet } from '../cloud/enrollmentStore.ts';
import { startCloud } from '../cloud/main.ts';
import type { ModerationPort } from '../cloud/moderation.ts';
import { createFileStyleResolver, loadPresetCatalogFromPath } from '../cloud/presetCatalog.ts';
import { createCloudStore } from '../cloud/store.ts';
import { ACCOUNT_TOMBSTONE_SCOPE, readAccountTombstone } from '../cloud/tombstone.ts';
import { kieTaskOf } from '../lib/cloud/kieTask.ts';
import { BETA_CONSENT_VERSION } from '../shared/cloud/consentVersion.ts';
import {
  BODY_SHEET_TEMPLATE_ID, BODY_SHEET_TEMPLATE_VERSION, bodySheetTemplateInputSchema,
  ENROLLMENT_BODY_TYPES, ENROLLMENT_SHEET_ACCEPTED_SIZES, ENROLLMENT_SHEET_BYTES_TTL_MS,
  ENROLLMENT_BODY_SHEET_SIZE, ENROLLMENT_SHEET_MAX_B64_BYTES, ENROLLMENT_SHEET_SIZE, ENROLLMENT_SHEETS_LIMIT,
  FACE_SHEET_TEMPLATE_ID, FACE_SHEET_TEMPLATE_VERSION, faceSheetOptionsSchema, faceSheetTemplateInputSchema,
  STYLE_WITH_SHEET_TEMPLATE_ID, STYLE_WITH_SHEET_TEMPLATE_VERSION, styleWithSheetTemplateInputSchema,
  type EnrollmentBodyType,
} from '../shared/cloud/enrollment.ts';
import { PRESET_FEED_SCHEMA } from '../shared/preset/feedTypes.ts';
import { cloudPng } from './_cloudJobsFixture.ts';
import { FakeFalQueue } from './_fakeFalQueue.ts';

const PNG_B64 = cloudPng.toString('base64');
const PNG_SHA = createHash('sha256').update(cloudPng).digest('hex');
const ALT_PNG = Buffer.concat([cloudPng, Buffer.from([0])]);
const ALT_B64 = ALT_PNG.toString('base64');
const ALT_SHA = createHash('sha256').update(ALT_PNG).digest('hex');
const kstMs = (iso: string) => Date.parse(iso);

function makeTempDir(t: test.TestContext, prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  return dir;
}

const faceInput = (retouch: 'none' | 'bare' | 'r1' | 'r2' = 'bare', count = 3, fidelity?: 'standard' | 'strict') => ({
  kind: 'image' as const, modelId: 'seedream-5-5' as const, size: ENROLLMENT_SHEET_SIZE,
  quality: 'high' as const, format: 'png' as const,
  template: { id: FACE_SHEET_TEMPLATE_ID, options: { retouch, ...(fidelity ? { fidelity } : {}) } },
  images: Array.from({ length: count }, () => ({ b64: PNG_B64 })),
});

const bodyInput = (sourceSheetId: string, build: EnrollmentBodyType = 'f_average', imgB64 = PNG_B64) => ({
  kind: 'image' as const, modelId: 'seedream-5-5' as const, size: ENROLLMENT_SHEET_SIZE,
  quality: 'high' as const, format: 'png' as const,
  template: { id: BODY_SHEET_TEMPLATE_ID, options: { build }, sourceSheetId },
  images: [{ b64: imgB64 }],
});

const GOOGLE_ISSUER = 'https://accounts.google.com';
const GOOGLE_CLIENT_ID = 'enroll-google-client';
const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';

function makeJwtSigner(kid: string) {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' };
  const signToken = (claims: Record<string, unknown>) => {
    const content = [{ alg: 'RS256', kid }, claims].map(v => Buffer.from(JSON.stringify(v)).toString('base64url')).join('.');
    return `${content}.${sign('RSA-SHA256', Buffer.from(content), privateKey).toString('base64url')}`;
  };
  return { jwk, signToken };
}

async function cloudEnrollmentEnv(
  t: test.TestContext,
  options: { moderation?: ModerationPort; requireConsent?: boolean; startMs?: number; presetFeedPath?: string; queuePng?: Buffer } = {},
) {
  let nowMs = options.startMs ?? kstMs('2026-11-29T12:00:00+09:00');
  const dir = makeTempDir(t, 'cloud-enroll-');
  const signer = makeJwtSigner('enroll-kid');
  const queue = await FakeFalQueue.start(options.queuePng ?? cloudPng);
  queue.completeAfter = 0;
  const mod = options.moderation ?? {
    async checkInput() { return { outcome: 'allow', minorRisk: false, scene: 'social', checkedAt: nowMs }; },
    async checkOutput() { return { outcome: 'allow', minorRisk: false, scene: 'social', checkedAt: nowMs }; },
  };
  const cloud = await startCloud({
    IMGGEN2_CLOUD_DB_PATH: join(dir, 'cloud.sqlite'),
    IMGGEN2_CLOUD_GOOGLE_CLIENT_ID: GOOGLE_CLIENT_ID,
    IMGGEN2_CLOUD_PORT: '0',
    IMGGEN2_CLOUD_REQUIRE_CONSENT: options.requireConsent ? '1' : '0',
    ...(options.presetFeedPath ? { IMGGEN2_CLOUD_PRESET_FEED_PATH: options.presetFeedPath } : {}),
  }, {
    falPort: queue.port(), moderation: mod, now: () => nowMs,
    pricing: { version: 'enroll-test-v1', price: () => ({ chargeCredits: 11, basis: 'exact' }) },
    ...(options.presetFeedPath ? {} : {
      resolveStylePrompt: id => (id === 'coastal-editorial' ? { prompt: 'Warm sunset coastal editorial portrait in linen shirt', people: 1 }
        : id === 'couple-snap' ? { prompt: 'Two friends laughing on a city street', people: 2 } : null),
    }),
    oidcFetch: (async (input: string | URL) => String(input) === GOOGLE_JWKS_URL
      ? new Response(JSON.stringify({ keys: [signer.jwk] }), { status: 200, headers: { 'content-type': 'application/json' } })
      : new Response('{}', { status: 404 })) as typeof fetch,
  });
  t.after(async () => { await cloud.close(); await queue.close(); });
  const addr = cloud.server.address();
  assert.ok(addr && typeof addr !== 'string');
  const base = `http://127.0.0.1:${addr.port}`;
  const call = (path: string, method = 'GET', token?: string, body?: unknown) => fetch(`${base}${path}`, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const login = async (sub = 'same-google-subject') => {
    const { nonce } = await (await call('/v1/auth/native/challenge', 'POST', undefined, { provider: 'google', platform: 'ios' })).json();
    const idToken = signer.signToken({ nonce, iss: GOOGLE_ISSUER, sub, aud: GOOGLE_CLIENT_ID, iat: Math.floor(nowMs / 1000), exp: Math.floor(nowMs / 1000) + 300 });
    const res = await call('/v1/auth/native', 'POST', undefined, { provider: 'google', idToken, nonce, platform: 'ios' });
    assert.equal(res.status, 200);
    const body = await res.json();
    return { token: body.token as string, accountId: body.session.accountId as string };
  };
  return { dir, backupDir: join(dir, 'backups'), cloud, queue, call, login, now: () => nowMs, at: (next: number) => { nowMs = next; } };
}

async function runHttpSheetJob(fx: Awaited<ReturnType<typeof cloudEnrollmentEnv>>, token: string, attemptId: string, input: unknown) {
  const quoteRes = await fx.call('/v1/quotes', 'POST', token, input);
  assert.equal(quoteRes.status, 200);
  const { quote } = await quoteRes.json();
  const jobRes = await fx.call('/v1/jobs', 'POST', token, { clientAttemptId: attemptId, quoteId: quote.quoteId, input });
  assert.equal(jobRes.status, 200);
  const created = await jobRes.json();
  const recRes = await fx.call(`/v1/jobs/${created.id}/reconcile`, 'POST', token, {});
  assert.equal(recRes.status, 200);
  return { quote, job: await recRes.json() };
}

test('SV-24: builds versioned prompts/digests and rejects >3 references or invalid options', () => {
  const f1 = buildFaceSheetPrompt({ retouch: 'bare' }, 1);
  const f2 = buildFaceSheetPrompt({ retouch: 'r2' }, 2);
  const f3 = buildFaceSheetPrompt({ retouch: 'r1' }, 3);
  assert.equal(f1.templateVersion, FACE_SHEET_TEMPLATE_VERSION);
  assert.ok(f1.prompt.includes('The attached photo is the sole identity source;'));
  assert.ok(f1.prompt.includes('Keep 参考人物の顔・肤色・年龄 as-is (原貌、不改骨相五官'));
  assert.ok(f1.prompt.includes('\nMAKEUP: Bare face'));
  assert.ok(f2.prompt.includes('Image 1 anchors') && f2.prompt.includes('Image 2 adds'));
  assert.ok(f3.prompt.includes('The attached photos show the same person as the sole identity source'));
  assert.ok(f3.prompt.includes('Image 1 anchors') && f3.prompt.includes('Image 3 informs'));
  assert.ok(f3.prompt.includes('\nMAKEUP: Keep 参考人物の妆容 from the photos'));
  assert.ok(f1.prompt.length >= 5 && f1.prompt.length <= 5000);
  assert.equal(ENROLLMENT_SHEET_SIZE, 'fal:3:2:1.5K');
  for (const legacySize of ENROLLMENT_SHEET_ACCEPTED_SIZES) {
    assert.equal(faceSheetTemplateInputSchema.safeParse({ ...faceInput('bare', 1), size: legacySize }).success, true);
    assert.equal(bodySheetTemplateInputSchema.safeParse({ ...bodyInput('sheet-1', 'f_average'), size: legacySize }).success, true);
    assert.equal(buildFaceSheetPrompt({ retouch: 'bare' }, 1, { size: legacySize }).size, ENROLLMENT_SHEET_SIZE);
    assert.equal(buildBodySheetPrompt({ build: 'f_slim' }, 1, { size: legacySize }).size, ENROLLMENT_BODY_SHEET_SIZE);
  }
  assert.equal(faceSheetTemplateInputSchema.safeParse({ ...faceInput('bare', 1), size: 'fal:3:4:1.5K' }).success, false);
  for (const retouch of ['none', 'bare', 'r1', 'r2'] as const) {
    for (const count of [1, 2, 3]) {
      const built = buildFaceSheetPrompt({ retouch }, count);
      const words = built.prompt.trim().split(/\s+/).length;
      assert.ok(words < 600, `face ${count} ${retouch} words=${words}`);
      assert.ok(built.prompt.length <= 4500, `face ${count} ${retouch} len=${built.prompt.length}`);
      assert.ok(Buffer.byteLength(built.prompt, 'utf8') <= 5000, `face ${count} ${retouch} bytes=${Buffer.byteLength(built.prompt, 'utf8')}`);
      assert.ok(!built.prompt.includes('16:9') && !built.prompt.includes('3:2') && !built.prompt.includes('3:4') && !built.prompt.includes('1:1') && !built.prompt.includes('5500K'));
      assert.ok(built.prompt.includes('LEFT COLUMN (50% width, full height vertical portrait)'));
      assert.ok(built.prompt.includes('MIDDLE COLUMN (25% width, full height, two equal stacked head-and-neck portraits)'));
      assert.ok(built.prompt.includes('RIGHT COLUMN (25% width, full height)'));
      assert.ok(built.prompt.includes('plain fitted white shorts and plain white low-top sneakers, no logos, pure white matte stretch fabric (哑光 무광) with no off-white or gray shift'));
      assert.ok(built.prompt.includes('if male: bare-chested, mid-thigh shorts'));
      assert.ok(built.prompt.includes('if female: fitted white spaghetti-strap cropped camisole, bare midriff, low-rise shorts'));
      assert.ok(!built.prompt.includes('a plain fitted white spaghetti-strap cropped camisole'));
      assert.ok(built.prompt.includes('neck-down body view with no head'));
      assert.ok(built.prompt.includes('head, chin, face and hair are outside the frame'));
      assert.ok(built.prompt.includes('face appearing only in the left and middle portraits and never in the right body column'));
      assert.ok(!built.prompt.includes('from hair to soles'));
      assert.ok(!built.prompt.includes('full-body face'));
      assert.ok(built.prompt.includes('toward the left edge in the left-side angle view and toward the right edge in the right-side angle view'));
      assert.ok(built.prompt.includes('authentic 피부결, 自然な肌, real skin pores, natural hair texture and matte fabric weave'));
      assert.ok(!built.prompt.includes('hair strands'));
    }
  }

  // Unified 1-shot face_sheet: build is optional (sex-neutral average text + gender-conditional outfit when omitted); the 16 keys validate and inject their canonical build and outfit.
  const faceNoBuild = buildFaceSheetPrompt({ retouch: 'bare' }, 1).prompt;
  assert.ok(faceNoBuild.includes('A balanced average build'));
  assert.ok(faceNoBuild.includes('if male: bare-chested, mid-thigh shorts'));
  assert.ok(faceNoBuild.includes('if female: fitted white spaghetti-strap cropped camisole, bare midriff, low-rise shorts'));
  for (const build of ENROLLMENT_BODY_TYPES) {
    assert.equal(faceSheetTemplateInputSchema.safeParse({
      ...faceInput('bare', 1),
      template: { id: FACE_SHEET_TEMPLATE_ID, options: { retouch: 'bare', build } },
    }).success, true);
    const faceWithBuild = buildFaceSheetPrompt({ beauty: 'natural', makeup: 'remove', fidelity: 'strict', build }, 3);
    assert.ok(faceWithBuild.prompt.length <= 5000, `${build} face len=${faceWithBuild.prompt.length}`);
    assert.notEqual(faceWithBuild.prompt, faceNoBuild);
    assert.equal(faceWithBuild.prompt.includes('bare-chested'), build.startsWith('m_'));
    assert.equal(faceWithBuild.prompt.includes('spaghetti-strap cropped camisole'), build.startsWith('f_'));
    if (build.startsWith('m_')) {
      assert.ok(faceWithBuild.prompt.includes('plain fitted white mid-thigh shorts and plain white low-top sneakers, bare-chested, with no logos'));
      assert.doesNotMatch(faceWithBuild.prompt, /camisole|spaghetti-strap|\bshirt\b/i);
    } else {
      assert.ok(faceWithBuild.prompt.includes('a plain fitted white spaghetti-strap cropped camisole showing a bare waist and midriff, plain fitted white low-rise shorts, and plain white low-top sneakers with no logos'));
    }
  }
  assert.ok(buildFaceSheetPrompt({ retouch: 'bare', build: 'f_glamour' }, 1).prompt.includes('bombshell hourglass'));
  // 옛 앱 번들이 보내는 옛 체형 키는 얼굴 시트에서 무시하고 중립 문장으로 만든다(등록이 막히지 않게).
  for (const legacy of ['average', 'slim', 'broad_shoulder', 'xwide']) {
    assert.equal(buildFaceSheetPrompt({ retouch: 'bare', build: legacy }, 1).prompt, faceNoBuild);
    assert.equal(faceSheetTemplateInputSchema.safeParse({
      ...faceInput('bare', 1),
      template: { id: FACE_SHEET_TEMPLATE_ID, options: { retouch: 'bare', build: legacy } },
    }).success, true);
  }

  const all = ENROLLMENT_BODY_TYPES.map(build => buildBodySheetPrompt({ build }, 1));
  for (const b of all) {
    assert.equal(b.templateVersion, BODY_SHEET_TEMPLATE_VERSION);
    assert.ok(b.prompt.length >= 5 && b.prompt.length <= 5000);
    assert.equal(b.prompt.split('\n').length, 9);
  }
  assert.equal(new Set(all.map(b => b.prompt)).size, ENROLLMENT_BODY_TYPES.length);
  const lines = (build: EnrollmentBodyType) => buildBodySheetPrompt({ build }, 1).prompt.split('\n');
  const diff = (a: EnrollmentBodyType, b: EnrollmentBodyType) => lines(a).filter((line, i) => line !== lines(b)[i]).length;
  assert.equal(diff('f_slim', 'f_plus'), 1);
  assert.equal(diff('f_average', 'm_average'), 2);
  assert.throws(() => buildBodySheetPrompt({ build: 'medium' }, 1), /CLOUD_TEMPLATE_OPTION_INVALID/);

  const sFace = buildStyleWithSheetPrompt({ stylePrompt: 'Soft film cafe portrait', sheetKind: 'face_sheet' });
  const sBody = buildStyleWithSheetPrompt({ stylePrompt: 'Soft film cafe portrait', sheetKind: 'body_sheet', sheetTemplateVersion: BODY_SHEET_TEMPLATE_VERSION });
  // 현재 버전이 아닌 body_sheet(운영에 이미 있는 v1·v2 3칸 시트, 버전 없음)는 옛 문장이다.
  const sLegacyV2 = buildStyleWithSheetPrompt({ stylePrompt: 'Soft film cafe portrait', sheetKind: 'body_sheet', sheetTemplateVersion: 'body-sheet-v2' });
  const sNoVersion = buildStyleWithSheetPrompt({ stylePrompt: 'Soft film cafe portrait', sheetKind: 'body_sheet' });
  assert.equal(sFace.templateVersion, STYLE_WITH_SHEET_TEMPLATE_VERSION);
  assert.ok(sFace.prompt.startsWith('IDENTITY LOCK:'));
  assert.ok(sFace.prompt.includes('Keep 参考人物の顔・肤色・年龄・体型 as-is (原貌、无美颜); take no 服装・髪型・背景・姿势・光 from it.'));
  assert.ok(sBody.prompt.includes('Keep 参考人物の顔・肤色・年龄・体型 as-is (原貌、无美颜); take no 服装・髪型・背景・姿势・光 from it.'));
  assert.ok(sFace.prompt.includes('LOOK TO APPLY: Soft film cafe portrait'));
  assert.ok(sFace.prompt.indexOf('IDENTITY LOCK:') < sFace.prompt.indexOf('LOOK TO APPLY:'));
  // 구도 경고 줄은 뺐다. 룩 문장이 마지막 줄이고 그 뒤에 서버가 붙이는 줄이 없다.
  const sLegacy = buildStyleWithSheetPrompt({ stylePrompt: 'Soft film cafe portrait', sheetKind: 'body_sheet', sheetTemplateVersion: 'body-sheet-v1' });
  for (const built of [sFace, sBody, sLegacy, sLegacyV2, sNoVersion]) {
    assert.equal(built.prompt.includes('COMPOSITION GUARD'), false);
    assert.equal(built.prompt.split('\n').length, 2);
    assert.ok(built.prompt.endsWith('LOOK TO APPLY: Soft film cafe portrait'));
  }
  // 옛 v1·v2(3칸 전신 시트)와 버전 없음은 얼굴 시트와 같은 문장, 현재 체형 시트(목 아래 + 초상)만 다른 문장이다.
  for (const old of [sLegacy, sLegacyV2, sNoVersion]) assert.equal(old.prompt, sFace.prompt);
  assert.equal(sBody.prompt.includes('full body'), false);
  assert.notEqual(sBody.prompt, sLegacy.prompt);
  // 저장돼 있던 body-sheet-v3·v4·v5 시트도 새 버전과 같은 목 아래 시트 문장을 받는다(옛 3칸 문장으로 떨어지지 않는다).
  const sBodyV3 = buildStyleWithSheetPrompt({ stylePrompt: 'Soft film cafe portrait', sheetKind: 'body_sheet', sheetTemplateVersion: 'body-sheet-v3' });
  const sBodyV4 = buildStyleWithSheetPrompt({ stylePrompt: 'Soft film cafe portrait', sheetKind: 'body_sheet', sheetTemplateVersion: 'body-sheet-v4' });
  const sBodyV5 = buildStyleWithSheetPrompt({ stylePrompt: 'Soft film cafe portrait', sheetKind: 'body_sheet', sheetTemplateVersion: 'body-sheet-v5' });
  assert.equal(sBodyV3.prompt, sBody.prompt);
  assert.equal(sBodyV4.prompt, sBody.prompt);
  assert.equal(sBodyV5.prompt, sBody.prompt);
  // MPW v4.9.4 압축 정체성 1문장 적용 후 감싸는 고정 문장은 380자 이하로 유지된다.
  for (const built of [sFace, sBody, sLegacy]) {
    const wrapper = built.prompt.length - 'Soft film cafe portrait'.length;
    assert.ok(wrapper <= 380, `wrapper len=${wrapper}`);
  }
  // 한도 경계: 고정 문장을 뺀 자리를 꽉 채운 스타일 문장은 만들어지고 한 글자 넘으면 거절된다.
  for (const sheet of [{ sheetKind: 'face_sheet' as const }, { sheetKind: 'body_sheet' as const, sheetTemplateVersion: BODY_SHEET_TEMPLATE_VERSION }]) {
    const wrapper = buildStyleWithSheetPrompt({ stylePrompt: 'x', ...sheet }).prompt.length - 1;
    assert.equal(buildStyleWithSheetPrompt({ stylePrompt: 'x'.repeat(5000 - wrapper), ...sheet }).prompt.length, 5000);
    assert.throws(() => buildStyleWithSheetPrompt({ stylePrompt: 'x'.repeat(5001 - wrapper), ...sheet }), /CLOUD_TEMPLATE_PROMPT_INVALID/);
  }

  const d1 = enrollmentTemplateDigest({
    kind: 'face_sheet', templateVersion: 'face-sheet-v1', options: { retouch: 'bare' },
    size: ENROLLMENT_SHEET_SIZE, quality: 'high', format: 'png', images: [{ b64: PNG_B64 }],
  });
  const d2 = enrollmentTemplateDigest({
    kind: 'face_sheet', templateVersion: 'face-sheet-v2', options: { retouch: 'bare' },
    size: ENROLLMENT_SHEET_SIZE, quality: 'high', format: 'png', images: [{ b64: PNG_B64 }],
  });
  assert.notEqual(d1, d2);

  assert.throws(() => buildFaceSheetPrompt({ retouch: 'bare' }, 0), /CLOUD_TEMPLATE_IMAGE_COUNT_INVALID/);
  assert.throws(() => buildFaceSheetPrompt({ retouch: 'bare' }, 4), /CLOUD_TEMPLATE_IMAGE_COUNT_INVALID/);
  assert.throws(() => buildBodySheetPrompt({ build: 'f_average' }, 4), /CLOUD_TEMPLATE_IMAGE_COUNT_INVALID/);
  assert.throws(() => buildFaceSheetPrompt({ retouch: 'extreme' }, 1), /CLOUD_TEMPLATE_OPTION_INVALID/);
  assert.throws(() => buildFaceSheetPrompt({ retouch: 'bare', fidelity: 'ultra' }, 1), /CLOUD_TEMPLATE_OPTION_INVALID/);
  assert.throws(() => buildFaceSheetPrompt({ retouch: 'bare', build: 'giant' }, 1), /CLOUD_TEMPLATE_OPTION_INVALID/);
  assert.throws(() => buildBodySheetPrompt({ build: 'giant' }, 1), /CLOUD_TEMPLATE_OPTION_INVALID/);
  assert.throws(() => buildFaceSheetPrompt({ retouch: 'bare' }, 1, { size: 'fal:3:4:1.5K' }), /CLOUD_TEMPLATE_OPTION_INVALID/);
  assert.throws(() => buildStyleWithSheetPrompt({ stylePrompt: ' ', sheetKind: 'face_sheet' }), /CLOUD_TEMPLATE_OPTION_INVALID/);
  assert.throws(() => buildStyleWithSheetPrompt({ stylePrompt: 'Cafe look', sheetKind: 'face_sheet', imageCount: 2 }), /CLOUD_TEMPLATE_IMAGE_COUNT_INVALID/);

  // Strict identity fidelity mode: backward-compat default, anti-beautification lock, <600 words, distinct digest.
  assert.equal(buildFaceSheetPrompt({ retouch: 'bare' }, 1).prompt, buildFaceSheetPrompt({ retouch: 'bare', fidelity: 'standard' }, 1).prompt);
  for (const retouch of ['none', 'bare', 'r1', 'r2'] as const) {
    for (const count of [1, 2, 3]) {
      const strictBuilt = buildFaceSheetPrompt({ retouch, fidelity: 'strict' }, count);
      const words = strictBuilt.prompt.trim().split(/\s+/).length;
      assert.ok(words < 600, `strict face ${count} ${retouch} words=${words}`);
      assert.ok(strictBuilt.prompt.length <= 4500, `strict face ${count} ${retouch} len=${strictBuilt.prompt.length}`);
      assert.ok(Buffer.byteLength(strictBuilt.prompt, 'utf8') <= 5000);
      assert.ok(strictBuilt.prompt.includes('~25 degrees'));
      assert.ok(strictBuilt.prompt.includes('Exact faithful likeness of'));
      assert.ok(strictBuilt.prompt.includes('禁止瘦脸大眼垫鼻丰唇'));
      assert.ok(strictBuilt.prompt.includes('without slimming the jaw into a V-line'));
      assert.ok(!strictBuilt.prompt.includes('full-body face'));
    }
  }
  const dStd = enrollmentTemplateDigest({
    kind: 'face_sheet', templateVersion: FACE_SHEET_TEMPLATE_VERSION, options: { retouch: 'bare' },
    size: ENROLLMENT_SHEET_SIZE, quality: 'high', format: 'png', images: [{ b64: PNG_B64 }],
  });
  const dStrict = enrollmentTemplateDigest({
    kind: 'face_sheet', templateVersion: FACE_SHEET_TEMPLATE_VERSION, options: { retouch: 'bare', fidelity: 'strict' },
    size: ENROLLMENT_SHEET_SIZE, quality: 'high', format: 'png', images: [{ b64: PNG_B64 }],
  });
  assert.notEqual(dStd, dStrict);
});

// 다듬기 두 축(다듬기 정도 × 메이크업)과 시트 문장 구조. 문구가 아니라 줄 구조·대응·길이를 고정한다.
const AXES = ['original', 'natural', 'pretty'].flatMap(beauty => ['keep', 'remove', 'add'].map(makeup => ({ beauty, makeup })));
const LEGACY_TO_AXES = {
  none: { beauty: 'original', makeup: 'keep' }, bare: { beauty: 'natural', makeup: 'remove' },
  r1: { beauty: 'natural', makeup: 'keep' }, r2: { beauty: 'pretty', makeup: 'keep' },
} as const;
const FIDELITIES = [undefined, 'standard', 'strict'] as const;
const lineOf = (prompt: string, label: string) => prompt.split('\n').filter(line => line.startsWith(`${label}:`));
const wordsOf = (prompt: string) => prompt.trim().split(/\s+/).length;

test('시트 다듬기: 옛 retouch 4값은 대응하는 두 축과 같은 프롬프트·옵션·digest이고 새 값을 옛 이름으로 읽지 않는다', async t => {
  const db = new Database(':memory:');
  t.after(() => db.close());
  const svc = createEnrollmentService({ store: createCloudStore(db) });
  for (const [retouch, axes] of Object.entries(LEGACY_TO_AXES)) {
    assert.deepEqual(faceSheetOptionsSchema.parse({ retouch }), axes);
    assert.deepEqual(faceSheetOptionsSchema.parse({ retouch, fidelity: 'strict' }), { ...axes, fidelity: 'strict' });
    for (const count of [1, 2, 3]) {
      for (const fidelity of FIDELITIES) {
        const legacy = buildFaceSheetPrompt({ retouch, ...(fidelity ? { fidelity } : {}) }, count);
        const twoAxis = buildFaceSheetPrompt({ ...axes, ...(fidelity ? { fidelity } : {}) }, count);
        assert.equal(legacy.prompt, twoAxis.prompt, `${retouch} ${count} ${fidelity}`);
        assert.equal(legacy.templateVersion, 'face-sheet-v6');
      }
      const oldInput = faceInput(retouch as keyof typeof LEGACY_TO_AXES, count);
      const newInput = { ...oldInput, template: { id: FACE_SHEET_TEMPLATE_ID, options: { ...axes } } };
      const [a, b] = await Promise.all([svc.resolveTemplatedInput('acct', oldInput), svc.resolveTemplatedInput('acct', newInput)]);
      assert.equal(a.digest, b.digest);
      assert.equal(a.concreteInput.prompt, b.concreteInput.prompt);
    }
  }
  // 9조합은 모두 다른 프롬프트다.
  assert.equal(new Set(AXES.map(axes => buildFaceSheetPrompt(axes, 1).prompt)).size, 9);
  // retouch와 두 축을 같이 보내거나, 한 축만 보내거나, 대응표에 없는 값은 거절한다(옛 이름 호환 alias를 만들지 않는다).
  for (const bad of [{ retouch: 'bare', beauty: 'natural', makeup: 'remove' }, { retouch: 'bare', makeup: 'keep' }, { beauty: 'natural' },
    { makeup: 'keep' }, { retouch: 'constructor' }, { retouch: '__proto__' }, { retouch: 'toString' }, { beauty: 'r1', makeup: 'keep' },
    { beauty: 'none', makeup: 'keep' }, { beauty: 'natural', makeup: 'bare' }, {}]) {
    assert.throws(() => buildFaceSheetPrompt(bad, 1), /CLOUD_TEMPLATE_OPTION_INVALID/, JSON.stringify(bad));
  }
  assert.equal(faceSheetTemplateInputSchema.safeParse({ ...faceInput('bare', 1), template: { id: FACE_SHEET_TEMPLATE_ID, options: { beauty: 'pretty', makeup: 'add', fidelity: 'strict' } } }).success, true);
});

test('시트 문장: 앞머리 낱말이 없고 머리는 HAIR 한 줄, 조명은 얼굴·체형 모두 같은 한 줄이다', () => {
  const lights = new Set<string>();
  for (const axes of AXES) {
    for (const fidelity of FIDELITIES) {
      for (const count of [1, 2, 3]) {
        const { prompt } = buildFaceSheetPrompt({ ...axes, ...(fidelity ? { fidelity } : {}) }, count);
        assert.doesNotMatch(prompt, /\b(bangs?|fringe|hairstyle|ponytail)\b/i);
        assert.equal(lineOf(prompt, 'HAIR').length, 1);
        assert.ok(lineOf(prompt, 'HAIR')[0]!.includes('all three portrait views'));
        assert.equal(lineOf(prompt, 'MAKEUP').length, 1);
        assert.equal(lineOf(prompt, 'RETOUCH').length, 1);
        assert.equal(lineOf(prompt, 'LIGHT').length, 1);
        // 머리 낱말은 HAIR 줄 밖에서 머리 모양을 정하지 않는다: 정체성·다듬기·화장 줄에는 hair가 없다.
        for (const label of ['IDENTITY', 'IDENTITY LOCK', 'RETOUCH', 'MAKEUP', 'LOOK']) {
          for (const line of lineOf(prompt, label)) assert.doesNotMatch(line, /hair/i, `${label}: ${line}`);
        }
        lights.add(lineOf(prompt, 'LIGHT')[0]!);
      }
    }
  }
  for (const build of ENROLLMENT_BODY_TYPES) {
    const { prompt } = buildBodySheetPrompt({ build }, 1);
    assert.doesNotMatch(prompt, /\b(bangs?|fringe|hairstyle|ponytail)\b/i);
    assert.equal(lineOf(prompt, 'LIGHT').length, 1);
    lights.add(lineOf(prompt, 'LIGHT')[0]!);
    assert.match(lineOf(prompt, 'IDENTITY')[0]!, /Copy the hair exactly from the sheet in both views/);
  }
  assert.equal(lights.size, 1, 'LIGHT 줄은 모든 시트에서 한 종류다');
  assert.doesNotMatch([...lights][0]!, /Match the photo/);
});

test('시트 다듬기: 두 축은 섞이지 않는다 (화장만 바꾸면 MAKEUP 줄만, 다듬기만 바꾸면 RETOUCH 줄만 달라진다)', () => {
  const differing = (a: string, b: string) => a.split('\n').flatMap((line, i) => (line === b.split('\n')[i] ? [] : [line.split(':')[0]]));
  for (const fidelity of FIDELITIES) {
    for (const count of [1, 2, 3]) {
      const at = (beauty: string, makeup: string) => buildFaceSheetPrompt({ beauty, makeup, ...(fidelity ? { fidelity } : {}) }, count).prompt;
      for (const beauty of ['original', 'natural', 'pretty']) {
        assert.deepEqual(differing(at(beauty, 'keep'), at(beauty, 'remove')), ['MAKEUP']);
        assert.deepEqual(differing(at(beauty, 'keep'), at(beauty, 'add')), ['MAKEUP']);
      }
      for (const makeup of ['keep', 'remove', 'add']) {
        assert.deepEqual(differing(at('original', makeup), at('natural', makeup)), ['RETOUCH']);
        assert.deepEqual(differing(at('natural', makeup), at('pretty', makeup)), ['RETOUCH']);
      }
      // 다듬기 줄에는 화장 낱말이, 화장 줄에는 피부 다듬기 낱말이 없다.
      for (const axes of AXES) {
        const prompt = at(axes.beauty, axes.makeup);
        assert.doesNotMatch(lineOf(prompt, 'RETOUCH')[0]!, /makeup|lip|blush|eyeshadow|eyeliner|mascara|lash/i);
        assert.doesNotMatch(lineOf(prompt, 'MAKEUP')[0]!, /blemish|redness|pores|glow|smooth|wrinkle|fine lines/i);
        // 정체성 줄은 骨相·五官 보존만 고정하고 无美颜을 넣지 않아 RETOUCH(natural·pretty)와 부딪히지 않는다(无美颜은 RETOUCH: None에만).
        for (const idLabel of ['IDENTITY', 'IDENTITY LOCK']) {
          for (const idLine of lineOf(prompt, idLabel)) assert.equal(idLine.includes('无美颜'), false, idLine);
        }
        assert.equal(lineOf(prompt, 'RETOUCH')[0]!.includes('无美颜'), axes.beauty === 'original');
        if (axes.makeup === 'add') {
          assert.doesNotMatch(lineOf(prompt, 'MAKEUP')[0]!, /eyeshadow|eyeliner|lid shading|lash-line/i);
        }
      }
    }
  }
});

test('시트 길이: 모든 조합이 4,500자·5,000바이트·600단어(체형 없는 얼굴 시트) 안이고 체형 시트는 9줄을 지킨다', () => {
  for (const axes of AXES) {
    for (const fidelity of FIDELITIES) {
      for (const count of [1, 2, 3]) {
        const noBuild = buildFaceSheetPrompt({ ...axes, ...(fidelity ? { fidelity } : {}) }, count).prompt;
        assert.ok(wordsOf(noBuild) < 600, `${JSON.stringify(axes)} ${fidelity} ${count} words=${wordsOf(noBuild)}`);
        assert.ok(noBuild.length <= 4500, `${JSON.stringify(axes)} ${fidelity} ${count} len=${noBuild.length}`);
        assert.ok(Buffer.byteLength(noBuild, 'utf8') <= 5000);
        for (const build of ENROLLMENT_BODY_TYPES) {
          const { prompt } = buildFaceSheetPrompt({ ...axes, ...(fidelity ? { fidelity } : {}), build }, count);
          assert.ok(prompt.length <= 4500, `${JSON.stringify(axes)} ${fidelity} ${count} ${build} len=${prompt.length}`);
          assert.ok(Buffer.byteLength(prompt, 'utf8') <= 5000, `${JSON.stringify(axes)} ${fidelity} ${count} ${build} bytes=${Buffer.byteLength(prompt, 'utf8')}`);
        }
      }
    }
  }
  for (const build of ENROLLMENT_BODY_TYPES) {
    const { prompt, templateVersion } = buildBodySheetPrompt({ build }, 1);
    assert.equal(templateVersion, 'body-sheet-v6');
    assert.equal(prompt.split('\n').length, 9);
    assert.ok(prompt.length <= 5000);
  }
});

test('SV-25: enforces 1-sheet lifetime allowance across DELETE /v1/account + rejoin via tombstone', async t => {
  const fx = await cloudEnrollmentEnv(t, { requireConsent: true });
  const s1 = await fx.login();
  assert.equal((await fx.call('/v1/consents', 'POST', s1.token, { version: BETA_CONSENT_VERSION })).status, 200);
  assert.equal((await fx.call('/v1/wallet/daily-free', 'POST', s1.token)).status, 200);
  assert.equal(fx.cloud.wallet.trialAvailable(s1.accountId), 10);

  const r1 = await runHttpSheetJob(fx, s1.token, 'f-1', faceInput('bare', 3));
  assert.equal(r1.quote.chargeCredits, 0);
  assert.equal(r1.quote.reason, 'enroll');
  assert.equal(r1.quote.templateVersion, FACE_SHEET_TEMPLATE_VERSION);
  assert.equal(r1.job.state, 'succeeded');
  assert.equal(fx.cloud.wallet.trialAvailable(s1.accountId), 10);

  const { quote: q2 } = await (await fx.call('/v1/quotes', 'POST', s1.token, bodyInput(r1.job.sheetId, 'f_average'))).json();
  assert.equal(q2.chargeCredits, 0);
  assert.equal(q2.reason, 'enroll');
  assert.equal(q2.templateVersion, BODY_SHEET_TEMPLATE_VERSION);

  fx.cloud.store.put(ENROLLMENT_ALLOWANCE_SCOPE, s1.accountId, {
    accountId: s1.accountId,
    enrollmentSheetsUsed: ENROLLMENT_SHEETS_LIMIT,
    enrollmentAttemptsUsed: 1,
    updatedAt: fx.now(),
  });
  assert.equal((await fx.call('/v1/account', 'DELETE', s1.token)).status, 200);
  const tombstone = readAccountTombstone(fx.cloud.store, GOOGLE_ISSUER, 'same-google-subject');
  assert.equal(tombstone?.enrollmentSheetsUsed, ENROLLMENT_SHEETS_LIMIT);
  assert.equal(tombstone?.enrollmentAttemptsUsed, 1);

  const s2 = await fx.login();
  assert.notEqual(s2.accountId, s1.accountId);
  assert.equal((await fx.call('/v1/consents', 'POST', s2.token, { version: BETA_CONSENT_VERSION })).status, 200);
  const allow2 = await (await fx.call('/v1/enrollment/allowance', 'GET', s2.token)).json();
  assert.deepEqual(allow2, { sheetsUsed: ENROLLMENT_SHEETS_LIMIT, sheetsLimit: ENROLLMENT_SHEETS_LIMIT, attemptsUsed: 1, attemptsLimit: 6, remainingSheets: 0, remainingAttempts: 5, sheets: [] });

  const { quote: qAfter } = await (await fx.call('/v1/quotes', 'POST', s2.token, faceInput('r2', 1))).json();
  assert.equal(qAfter.chargeCredits, 11);
  assert.equal(qAfter.reason, undefined);
  const jAfter = await fx.call('/v1/jobs', 'POST', s2.token, { clientAttemptId: 'f-after', quoteId: qAfter.quoteId, input: faceInput('r2', 1) });
  assert.equal(jAfter.status, 409);
  assert.deepEqual(await jAfter.json(), { code: 'CREDIT_INSUFFICIENT_BALANCE' });
});

test('SV-25: enforces 6-attempt lifetime limit across delete + rejoin via tombstone', async t => {
  const db = new Database(':memory:');
  t.after(() => db.close());
  const store = createCloudStore(db);
  let failGen = true;
  const svc = createEnrollmentService({
    store,
    moderation: { async checkInput() { return { outcome: 'allow' }; }, async checkOutput() { return { outcome: 'allow' }; } },
    generator: async () => { if (failGen) throw new Error('upstream fail'); return { bytes: cloudPng, contentType: 'image/png' }; },
  });
  store.put('identity', JSON.stringify(['https://issuer.test', 'sub-att']), 'acct-a1');
  for (let i = 0; i < 4; i++) {
    await assert.rejects(svc.createSheet('acct-a1', { kind: 'face_sheet', options: { retouch: 'bare' }, images: [{ b64: PNG_B64 }] }), /upstream fail/);
  }
  assert.equal(getEnrollmentAllowance(store, 'acct-a1').attemptsUsed, 4);
  await deleteAccount(store, 'acct-a1');
  store.put('identity', JSON.stringify(['https://issuer.test', 'sub-att']), 'acct-a2');
  for (let i = 0; i < 2; i++) {
    await assert.rejects(svc.createSheet('acct-a2', { kind: 'face_sheet', options: { retouch: 'bare' }, images: [{ b64: PNG_B64 }] }), /upstream fail/);
  }
  failGen = false;
  await assert.rejects(svc.createSheet('acct-a2', { kind: 'face_sheet', options: { retouch: 'bare' }, images: [{ b64: PNG_B64 }] }), /ENROLLMENT_ATTEMPT_LIMIT_EXCEEDED/);
});

test('SV-26: per-cut input moderation reject/fail-closed leaves zero input bytes in DB and output reject blocks storage', async t => {
  const inputCalls: number[] = [];
  let inMode: 'allow' | 'reject-cut2' | 'error' = 'reject-cut2';
  let outMode: 'allow' | 'reject' = 'allow';
  const moderation: ModerationPort = {
    async checkInput(req) {
      inputCalls.push(req.images.length);
      if (inMode === 'error') return { outcome: 'error', message: 'mod down', scene: 'social', checkedAt: 10 };
      if (inMode === 'reject-cut2' && inputCalls.length === 2) {
        return { outcome: 'reject', reason: 'bad cut 2', categories: ['nudity'], scene: 'social', checkedAt: 11 };
      }
      return { outcome: 'allow', minorRisk: false, scene: 'social', checkedAt: 12 };
    },
    async checkOutput() {
      if (outMode === 'reject') return { outcome: 'reject', reason: 'nsfw sheet', scene: 'social', checkedAt: 20 };
      return { outcome: 'allow', minorRisk: false, scene: 'social', checkedAt: 21 };
    },
  };
  const fx = await cloudEnrollmentEnv(t, { moderation });
  const { token, accountId } = await fx.login();
  const secretCut = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR42mP8z8BQz0AEwMgAAAPAAQF86b6CAAAAAElFTkSuQmCC', 'base64').toString('base64');
  const cut3Input = { ...faceInput('bare', 3), images: [{ b64: PNG_B64 }, { b64: secretCut }, { b64: ALT_B64 }] };
  const rej = await runHttpSheetJob(fx, token, 'in-rej', cut3Input);
  assert.deepEqual(inputCalls, [1, 1]);
  assert.deepEqual([rej.job.state, rej.job.code], ['failed', 'CONTENT_POLICY_REJECTED']);
  assert.equal(fx.queue.posts.length, 0);
  const allRows = JSON.stringify(fx.cloud.db.prepare('SELECT scope, id, value FROM cloud_records').all());
  assert.equal(allRows.includes(secretCut), false);

  inMode = 'error';
  const errJob = await runHttpSheetJob(fx, token, 'in-err', faceInput('bare', 1));
  assert.deepEqual([errJob.job.state, errJob.job.code], ['failed', 'MODERATION_UNAVAILABLE']);
  inMode = 'allow';
  outMode = 'reject';
  const outRej = await runHttpSheetJob(fx, token, 'out-rej', faceInput('bare', 1));
  assert.deepEqual([outRej.job.state, outRej.job.code], ['failed', 'CONTENT_POLICY_REJECTED']);
  assert.equal(fx.cloud.enrollment.listSheets(accountId).length, 0);
  assert.equal(fx.queue.posts.length, 1);
});

test('SV-26: minor_risk blocks body_sheet from prior face sheet and from direct input moderation', async t => {
  let inMinor = true;
  const moderation: ModerationPort = {
    async checkInput() { return { outcome: 'allow', minorRisk: inMinor, scene: 'social', checkedAt: 12 }; },
    async checkOutput() { return { outcome: 'allow', minorRisk: false, scene: 'social', checkedAt: 21 }; },
  };
  const fx = await cloudEnrollmentEnv(t, { moderation });
  const { token, accountId } = await fx.login();
  const minorFace = await runHttpSheetJob(fx, token, 'face-minor', faceInput('bare', 1));
  assert.equal(minorFace.job.state, 'succeeded');
  assert.equal(fx.cloud.enrollment.listSheets(accountId)[0]?.minorRisk, true);

  inMinor = false;
  const postsBefore = fx.queue.posts.length;
  const blockedQuote = await fx.call('/v1/quotes', 'POST', token, bodyInput(minorFace.job.sheetId, 'f_average'));
  assert.equal(blockedQuote.status, 403);
  assert.deepEqual(await blockedQuote.json(), { code: 'MINOR_RISK_BODY_BLOCKED' });
  assert.equal(fx.queue.posts.length, postsBefore);

  const svc = createEnrollmentService({
    store: fx.cloud.store,
    moderation: {
      async checkInput() { return { outcome: 'allow', minorRisk: true, scene: 'social', checkedAt: 30 }; },
      async checkOutput() { return { outcome: 'allow', minorRisk: false }; },
    },
    generator: async () => ({ bytes: cloudPng, contentType: 'image/png' }),
  });
  await assert.rejects(svc.createSheet('fresh-acct', { kind: 'body_sheet', options: { build: 'f_slim' }, images: [{ b64: PNG_B64 }] }), /MINOR_RISK_BODY_BLOCKED/);
});

test('SV-27: ack deletes sheet bytes immediately and 24h TTL sweep deletes expired bytes while preserving metadata', async t => {
  const start = kstMs('2026-11-29T10:00:00+09:00');
  const fx = await cloudEnrollmentEnv(t, { startMs: start });
  const session = await fx.login();

  const { job: s1 } = await runHttpSheetJob(fx, session.token, 'ack-sheet', faceInput('bare', 1));
  assert.equal((await fx.call(`/v1/jobs/${s1.id}/result`, 'GET', session.token)).status, 200);
  const ackRes = await fx.call(`/v1/enrollment/sheets/${s1.sheetId}/ack`, 'POST', session.token, {});
  assert.equal(ackRes.status, 200);
  const ackBody = await ackRes.json();
  assert.equal(ackBody.deleted, true);
  assert.equal(ackBody.sheetId, s1.sheetId);
  assert.equal(ackBody.downloadedAt, start);

  assert.equal((await fx.call(`/v1/jobs/${s1.id}/result`, 'GET', session.token)).status, 404);
  assert.equal(readEnrollmentSheetBytes(fx.cloud.store, session.accountId, s1.sheetId, start), undefined);
  const allowAfterAck = await (await fx.call('/v1/enrollment/allowance', 'GET', session.token)).json();
  assert.equal(allowAfterAck.sheets.length, 1);
  assert.equal(allowAfterAck.sheets[0].downloadedAt, start);
  assert.equal('b64' in allowAfterAck.sheets[0], false);

  fx.cloud.wallet.grantBeta(session.accountId, 20, start + 86400_000, 'ttl-beta', 'op-ttl');
  const { job: s2 } = await runHttpSheetJob(fx, session.token, 'ttl-sheet', faceInput('r2', 1));
  fx.at(start + ENROLLMENT_SHEET_BYTES_TTL_MS - 1);
  await fx.cloud.sweeper.run();
  assert.ok(readEnrollmentSheetBytes(fx.cloud.store, session.accountId, s2.sheetId, fx.now()));

  fx.at(start + ENROLLMENT_SHEET_BYTES_TTL_MS);
  await fx.cloud.sweeper.run();
  assert.equal(readEnrollmentSheetBytes(fx.cloud.store, session.accountId, s2.sheetId, fx.now()), undefined);
  assert.equal((await fx.call(`/v1/jobs/${s2.id}/result`, 'GET', session.token)).status, 404);
  assert.equal(fx.cloud.enrollment.listSheets(session.accountId).length, 2);
});

test('옛 body-sheet-v1·v2 시트도 스타일 생성에 쓰이고 옛 문장을 유지한다, 옛 체형 키 견적은 거절한다', async t => {
  const fx = await cloudEnrollmentEnv(t);
  const session = await fx.login();
  fx.cloud.wallet.grantBeta(session.accountId, 50, fx.now() + 86400_000, 'style-beta', 'op-1');
  for (const version of ['body-sheet-v1', 'body-sheet-v2']) {
    const sheetId = `legacy-${version}`;
    saveEnrollmentSheet(fx.cloud.store, { accountId: session.accountId, sheetId, kind: 'body_sheet',
      templateVersion: version, bytes: cloudPng, contentType: 'image/png', moderationResult: 'allow', minorRisk: false, nowMs: fx.now() });
    assert.ok(fx.cloud.enrollment.listSheets(session.accountId).some(sheet => sheet.id === sheetId));
    assert.equal(verifySheetForStyle(fx.cloud.store, session.accountId, sheetId, PNG_SHA).id, sheetId);
    const styleReq = {
      kind: 'image' as const, modelId: 'seedream-5-5' as const, size: 'fal:3:4:1.5K', quality: 'high' as const, format: 'png' as const,
      template: { id: STYLE_WITH_SHEET_TEMPLATE_ID, styleId: 'coastal-editorial', sheetId }, images: [{ b64: PNG_B64 }],
    };
    const { job } = await runHttpSheetJob(fx, session.token, `${sheetId}-style`, styleReq);
    assert.equal(job.state, 'succeeded');
    const sent = String((fx.queue.posts.at(-1)?.body as { prompt?: string })?.prompt);
    assert.equal(sent, buildStyleWithSheetPrompt({ stylePrompt: 'Warm sunset coastal editorial portrait in linen shirt',
      sheetKind: 'body_sheet', sheetTemplateVersion: version }).prompt);
    assert.ok(sent.includes('character sheet: front, 3/4, body'));
  }
  const { job: face } = await runHttpSheetJob(fx, session.token, 'face-old-key', faceInput('bare', 1));
  const stale = await fx.call('/v1/quotes', 'POST', session.token, bodyInput(face.sheetId, 'medium' as EnrollmentBodyType));
  assert.equal(stale.status, 400);
  assert.match(await stale.text(), /CLOUD_TEMPLATE_OPTION_INVALID/);
});

test('SV-28: verifySheetForStyle and style_with_sheet validate ownership, moderation, hash, and style prompt', async t => {
  const fx = await cloudEnrollmentEnv(t);
  const session = await fx.login();
  fx.cloud.wallet.grantBeta(session.accountId, 50, fx.now() + 86400_000, 'style-beta', 'op-1');
  const { job: face } = await runHttpSheetJob(fx, session.token, 'face-ref', faceInput('bare', 1));
  const { job: body } = await runHttpSheetJob(fx, session.token, 'body-ref', bodyInput(face.sheetId, 'm_heavy'));
  // Even after ack deletes sheet bytes, metadata hash allows style_with_sheet!
  assert.equal((await fx.call(`/v1/enrollment/sheets/${body.sheetId}/ack`, 'POST', session.token, {})).status, 200);

  const verified = verifySheetForStyle(fx.cloud.store, session.accountId, body.sheetId, PNG_SHA);
  assert.equal(verified.id, body.sheetId);
  assert.throws(() => verifySheetForStyle(fx.cloud.store, 'other-acct', body.sheetId, PNG_SHA), /ENROLLMENT_SHEET_FORBIDDEN/);
  assert.throws(() => verifySheetForStyle(fx.cloud.store, session.accountId, body.sheetId, ALT_SHA), /ENROLLMENT_SHEET_HASH_MISMATCH/);

  const styleReq = {
    kind: 'image' as const,
    modelId: 'seedream-5-5' as const,
    size: 'fal:3:4:1.5K',
    quality: 'high' as const,
    format: 'png' as const,
    template: { id: STYLE_WITH_SHEET_TEMPLATE_ID, styleId: 'coastal-editorial', sheetId: body.sheetId },
    images: [{ b64: PNG_B64 }],
  };
  const { quote, job: styleJob } = await runHttpSheetJob(fx, session.token, 'style-1', styleReq);
  assert.equal(quote.templateVersion, STYLE_WITH_SHEET_TEMPLATE_VERSION);
  assert.equal(quote.chargeCredits, 11);
  assert.equal(styleJob.state, 'succeeded');
  const sentPrompt = String((fx.queue.posts.at(-1)?.body as { prompt?: string })?.prompt);
  assert.ok(sentPrompt.includes('Warm sunset coastal editorial portrait in linen shirt'));
  assert.equal(sentPrompt, buildStyleWithSheetPrompt({ stylePrompt: 'Warm sunset coastal editorial portrait in linen shirt',
    sheetKind: 'body_sheet', sheetTemplateVersion: BODY_SHEET_TEMPLATE_VERSION }).prompt);

  const badHashQuote = await fx.call('/v1/quotes', 'POST', session.token, { ...styleReq, images: [{ b64: ALT_B64 }] });
  assert.equal(badHashQuote.status, 400);
  const multiPersonQuote = await fx.call('/v1/quotes', 'POST', session.token, {
    ...styleReq,
    template: { id: STYLE_WITH_SHEET_TEMPLATE_ID, styleId: 'couple-snap', sheetId: body.sheetId },
  });
  assert.equal(multiPersonQuote.status, 400);
});

test('SV-31: DELETE /v1/enrollment and DELETE /v1/account purge sheet data while isolating peers and passing verifyCloudBackup', async t => {
  const fx = await cloudEnrollmentEnv(t, { requireConsent: true });
  const s1 = await fx.login();
  assert.equal((await fx.call('/v1/enrollment', 'DELETE')).status, 401);

  // DELETE /v1/enrollment succeeds even while consent is still pending.
  const preDel = await fx.call('/v1/enrollment', 'DELETE', s1.token);
  assert.equal(preDel.status, 200);
  assert.deepEqual(await preDel.json(), { deleted: true, deletedSheets: 0, deletedBytes: 0 });

  assert.equal((await fx.call('/v1/consents', 'POST', s1.token, { version: BETA_CONSENT_VERSION })).status, 200);
  await runHttpSheetJob(fx, s1.token, 's1-face', faceInput('bare', 2));
  // Seed another account's enrollment data directly to verify strict isolation.
  fx.cloud.store.put(ENROLLMENT_SHEET_SCOPE, 'other-sheet', {
    id: 'other-sheet', accountId: 'other-acct', kind: 'face_sheet', templateVersion: FACE_SHEET_TEMPLATE_VERSION,
    resultHash: PNG_SHA, moderationResult: 'allow', minorRisk: false, createdAt: fx.now(), expiresAt: fx.now() + 86400_000,
  });
  fx.cloud.store.put(ENROLLMENT_SHEET_BYTES_SCOPE, 'other-sheet', {
    sheetId: 'other-sheet', accountId: 'other-acct', b64: PNG_B64, contentType: 'image/png',
    resultHash: PNG_SHA, size: cloudPng.byteLength, createdAt: fx.now(), expiresAt: fx.now() + 86400_000,
  });

  const delEnroll = await fx.call('/v1/enrollment', 'DELETE', s1.token);
  assert.equal(delEnroll.status, 200);
  assert.deepEqual(await delEnroll.json(), { deleted: true, deletedSheets: 1, deletedBytes: 1 });
  assert.equal(fx.cloud.enrollment.listSheets(s1.accountId).length, 0);
  assert.equal(fx.cloud.enrollment.getAllowance(s1.accountId).sheetsUsed, 1);
  assert.equal(fx.cloud.enrollment.listSheets('other-acct').length, 1);

  // Create one more paid sheet then delete whole account; verify DB + backup invariants.
  fx.cloud.wallet.grantBeta(s1.accountId, 20, fx.now() + 86400_000, 'sv31-beta', 'op-sv31');
  await runHttpSheetJob(fx, s1.token, 's1-face-2', faceInput('r1', 1));
  assert.equal((await fx.call('/v1/account', 'DELETE', s1.token)).status, 200);
  assert.equal(fx.cloud.store.listWhere(ENROLLMENT_SHEET_SCOPE, 'accountId', [s1.accountId], z.unknown()).length, 0);
  assert.equal(fx.cloud.store.listWhere(ENROLLMENT_SHEET_BYTES_SCOPE, 'accountId', [s1.accountId], z.unknown()).length, 0);
  assert.equal(fx.cloud.store.listWhere(ENROLLMENT_ALLOWANCE_SCOPE, 'accountId', [s1.accountId], z.unknown()).length, 0);
  assert.equal(fx.cloud.enrollment.listSheets('other-acct').length, 1);
  assert.equal(sweepExpiredSheetBytes(fx.cloud.store, fx.now() + 86400_001), 1);

  const backed = await backupCloudDb(fx.cloud.db, fx.backupDir, { now: () => new Date(fx.now()) });
  const summary = verifyCloudBackup(backed.filePath);
  assert.equal(summary.scopes[ACCOUNT_TOMBSTONE_SCOPE], 1);
  assert.equal(summary.scopes[ENROLLMENT_SHEET_BYTES_SCOPE] ?? 0, 0);
  assert.deepEqual(ackSheetDownload(fx.cloud.store, 'other-acct', 'other-sheet', fx.now()), {
    deleted: true, sheetId: 'other-sheet', downloadedAt: fx.now(),
  });
  assert.deepEqual(deleteEnrollment(fx.cloud.store, 'other-acct'), { deleted: true, deletedSheets: 1, deletedBytes: 0 });
});

test('두 건을 먼저 견적내도 진행 중인 무료 시트까지 세어 한 건만 접수한다', async t => {
  const fx = await cloudEnrollmentEnv(t), session = await fx.login(), input = faceInput('bare', 1);
  fx.cloud.store.put(ENROLLMENT_ALLOWANCE_SCOPE, session.accountId, {
    accountId: session.accountId,
    enrollmentSheetsUsed: ENROLLMENT_SHEETS_LIMIT - 1,
    enrollmentAttemptsUsed: 0,
    updatedAt: fx.now(),
  });
  fx.queue.hold = true;
  const quotes = await Promise.all(Array.from({ length: 2 }, async () => {
    const { quote } = await (await fx.call('/v1/quotes', 'POST', session.token, input)).json();
    assert.equal(quote.chargeCredits, 0);
    return quote.quoteId as string;
  }));
  const responses = await Promise.all(quotes.map(async (quoteId, index) => {
    const res = await fx.call('/v1/jobs', 'POST', session.token, { input, quoteId, clientAttemptId: 'parallel-' + index });
    return res.json();
  }));
  assert.equal(fx.queue.posts.length, 1);
  assert.equal(responses.filter(job => job.code === 'ENROLLMENT_SHEET_LIMIT_EXCEEDED').length, 1);
  assert.equal(getEnrollmentAllowance(fx.cloud.store, session.accountId).remainingSheets, 0);
});

test('등록 삭제 뒤 도착한 시트는 저장하지 않고 같은 작업을 종료한다', { timeout: 5000 }, async t => {
  const signals = new EventEmitter(), entered = once(signals, 'entered'), resume = once(signals, 'resume');
  t.after(() => { signals.emit('resume'); });
  const fx = await cloudEnrollmentEnv(t, { moderation: {
    async checkInput() { return { outcome: 'allow' }; },
    async checkOutput() { signals.emit('entered'); await resume; return { outcome: 'allow' }; },
  } });
  const { token, accountId } = await fx.login(), input = faceInput('bare', 1);
  const { quote } = await (await fx.call('/v1/quotes', 'POST', token, input)).json();
  const created = await (await fx.call('/v1/jobs', 'POST', token, { clientAttemptId: 'delete-race', input, quoteId: quote.quoteId })).json();
  const running = fx.cloud.worker.inspect(accountId, created.id);
  await entered;
  assert.equal((await fx.call('/v1/enrollment', 'DELETE', token)).status, 200);
  signals.emit('resume');
  assert.equal((await running).code, 'ENROLLMENT_DELETED');
  assert.equal(fx.cloud.enrollment.listSheets(accountId).length, 0);
  assert.equal((await fx.call('/v1/jobs/' + created.id + '/result', 'GET', token)).status, 409);
  assert.equal((await fx.cloud.worker.inspect(accountId, created.id)).code, 'ENROLLMENT_DELETED');
});

test('IMGGEN2_CLOUD_PRESET_FEED_PATH loads catalog, hot-reloads on mtime, and survives corrupt writes', async t => {
  const feedPath = join(makeTempDir(t, 'preset-feed-'), 'feed.json');
  const item = (id: string, prompt: string, people: number) => ({
    id, title: id, family: 'editorial', date: '2026-11-30', slot: 'lunch', publishedAt: '2026-11-30T03:00:00.000Z',
    cover: 'thumbs/a.webp', images: ['thumbs/a.webp'], prompt, aspect: '3:4', modelLabel: 'Seedream', source: { kind: 'threads' }, people,
  });
  const writeFeed = (presets: ReturnType<typeof item>[], mtimeSec: number) => {
    writeFileSync(feedPath, JSON.stringify({ schema: PRESET_FEED_SCHEMA, feedVersion: '0123456789abcdef', generatedAt: '2026-11-30T03:00:00.000Z', presets }));
    utimesSync(feedPath, mtimeSec, mtimeSec);
  };
  writeFeed([item('coastal-editorial', 'Warm sunset linen', 1), item('couple-snap', 'Two friends', 2)], 1_700_000_000);
  assert.equal(loadPresetCatalogFromPath(feedPath).get('coastal-editorial')?.prompt, 'Warm sunset linen');
  const resolver = createFileStyleResolver(feedPath);
  assert.deepEqual(await resolver('coastal-editorial'), { prompt: 'Warm sunset linen', people: 1 });
  writeFeed([item('coastal-editorial', 'Updated ocean breeze', 1), item('couple-snap', 'Two friends', 2)], 1_700_000_010);
  assert.equal((await resolver('coastal-editorial') as { prompt: string }).prompt, 'Updated ocean breeze');
  writeFileSync(feedPath, '{corrupt');
  utimesSync(feedPath, 1_700_000_020, 1_700_000_020);
  assert.equal((await resolver('coastal-editorial') as { prompt: string }).prompt, 'Updated ocean breeze');
  writeFeed([item('coastal-editorial', 'Warm sunset linen', 1), item('couple-snap', 'Two friends', 2)], 1_700_000_030);
  const fx = await cloudEnrollmentEnv(t, { presetFeedPath: feedPath }), s = await fx.login();
  const { job: face } = await runHttpSheetJob(fx, s.token, 'feed-face', faceInput('bare', 1));
  const styleReq = (styleId: string) => ({ kind: 'image', modelId: 'seedream-5-5', size: 'fal:3:4:1.5K', quality: 'high', format: 'png', template: { id: STYLE_WITH_SHEET_TEMPLATE_ID, styleId, sheetId: face.sheetId }, images: [{ b64: PNG_B64 }] });
  assert.equal((await fx.call('/v1/quotes', 'POST', s.token, styleReq('coastal-editorial'))).status, 200);
  assert.equal((await fx.call('/v1/quotes', 'POST', s.token, styleReq('couple-snap'))).status, 400);
  assert.equal((await fx.call('/v1/quotes', 'POST', s.token, styleReq('missing-style'))).status, 404);
});

test('verified >1MB base64 sheets pass /v1/quotes and /v1/jobs for body_sheet and style_with_sheet while face_sheet keeps 1MB cap', async t => {
  const largeSheetPng = await sharp(randomBytes(600 * 500 * 3), {
    raw: { width: 600, height: 500, channels: 3 },
  }).png().toBuffer();
  const largeSheetB64 = largeSheetPng.toString('base64');
  assert.ok(largeSheetB64.length > 1_000_000, `expected >1_000_000 b64 chars, got ${largeSheetB64.length}`);
  assert.ok(largeSheetB64.length <= ENROLLMENT_SHEET_MAX_B64_BYTES);

  const fx = await cloudEnrollmentEnv(t, { queuePng: largeSheetPng });
  const session = await fx.login();
  fx.cloud.wallet.grantBeta(session.accountId, 100, fx.now() + 86400_000, 'large-sheet-beta', 'op-large');

  const oversizedFaceInput = { ...faceInput('bare', 1), images: [{ b64: largeSheetB64 }] };
  const oversizedFaceQuote = await fx.call('/v1/quotes', 'POST', session.token, oversizedFaceInput);
  assert.equal(oversizedFaceQuote.status, 400);
  assert.deepEqual(await oversizedFaceQuote.json(), { code: 'CLOUD_TEMPLATE_OPTION_INVALID' });

  const oversizedFaceJob = await fx.call('/v1/jobs', 'POST', session.token, {
    clientAttemptId: 'oversized-face-job',
    quoteId: 'unused-quote',
    input: oversizedFaceInput,
  });
  assert.equal(oversizedFaceJob.status, 400);

  const { job: face } = await runHttpSheetJob(fx, session.token, 'large-face-sheet', faceInput('bare', 1, 'strict'));
  assert.equal(face.state, 'succeeded');
  assert.ok(String((fx.queue.posts.at(-1)?.body as { prompt?: string })?.prompt).includes('IDENTITY LOCK:'));
  const faceResultRes = await fx.call(`/v1/jobs/${face.id}/result`, 'GET', session.token);
  assert.equal(faceResultRes.status, 200);
  const storedFaceB64 = Buffer.from(await faceResultRes.arrayBuffer()).toString('base64');
  assert.ok(storedFaceB64.length > 1_000_000, `expected stored face sheet >1_000_000 b64 chars, got ${storedFaceB64.length}`);
  assert.ok(storedFaceB64.length <= ENROLLMENT_SHEET_MAX_B64_BYTES);

  const largeBodyReq = bodyInput(face.sheetId, 'f_average', storedFaceB64);
  const { job: body } = await runHttpSheetJob(fx, session.token, 'large-body-sheet', largeBodyReq);
  assert.equal(body.state, 'succeeded');
  const bodySentUrls = (fx.queue.posts.at(-1)?.body as { image_urls?: string[] })?.image_urls;
  assert.equal(bodySentUrls?.[0], `data:image/png;base64,${storedFaceB64}`);

  const largeStyleReq = {
    kind: 'image' as const,
    modelId: 'seedream-5-5' as const,
    size: 'fal:3:4:1.5K',
    quality: 'high' as const,
    format: 'png' as const,
    template: { id: STYLE_WITH_SHEET_TEMPLATE_ID, styleId: 'coastal-editorial', sheetId: face.sheetId },
    images: [{ b64: storedFaceB64 }],
  };
  const { job: style } = await runHttpSheetJob(fx, session.token, 'large-style-with-sheet', largeStyleReq);
  assert.equal(style.state, 'succeeded');
  const styleSentPayload = fx.queue.posts.at(-1)?.body;
  const styleSentUrls = (styleSentPayload as { image_urls?: string[] })?.image_urls;
  assert.equal(styleSentUrls?.[0], `data:image/png;base64,${storedFaceB64}`);
  const kieTask = kieTaskOf('bytedance/seedream/v5.5/edit', styleSentPayload);
  assert.ok(kieTask, 'kieTaskOf must accept verified >1MB face/body sheets instead of falling back to fal');
  assert.equal(kieTask.model, 'seedream/5-5-image-to-image');
  assert.equal(kieTask.images.length, 1);
  assert.equal(kieTask.images[0], storedFaceB64);

  const overCapB64 = 'A'.repeat(ENROLLMENT_SHEET_MAX_B64_BYTES + 4);
  assert.equal(bodySheetTemplateInputSchema.safeParse(bodyInput(face.sheetId, 'f_average', overCapB64)).success, false);
  assert.equal(styleWithSheetTemplateInputSchema.safeParse({ ...largeStyleReq, images: [{ b64: overCapB64 }] }).success, false);
  assert.equal(kieTaskOf('bytedance/seedream/v5.5/edit', { ...(styleSentPayload as Record<string, unknown>), image_urls: [`data:image/png;base64,${overCapB64}`] }), null);
});
