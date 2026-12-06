import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { detectImageMimeFromB64 } from '../lib/refs.js';
import { segmentUrlSchema } from '../shared/cloud/segments.js';

export const DEFAULT_MODERATION_SCENE = 'social';
export type ModerationScene = 'social' | 'strict' | 'adult' | (string & {});

export interface ModerationImage {
  readonly b64?: string | undefined;
  readonly contentType?: string | undefined;
  readonly url?: string | undefined;
}
export interface ModerationInputRequest {
  readonly prompt: string;
  readonly images: readonly ModerationImage[];
  readonly accountId: string;
  readonly jobId: string;
}
export interface ModerationOutputRequest {
  readonly bytes: Uint8Array;
  readonly contentType: string;
  readonly imageUrl?: string | undefined;
  readonly accountId: string;
  readonly jobId: string;
}
export type ModerationDecision =
  | { readonly outcome: 'allow'; readonly minorRisk?: boolean | undefined; readonly scene?: string | undefined; readonly checkedAt?: number | undefined }
  | { readonly outcome: 'reject'; readonly reason: string; readonly categories?: readonly string[] | undefined; readonly minorRisk?: boolean | undefined; readonly scene?: string | undefined; readonly checkedAt?: number | undefined }
  | { readonly outcome: 'error'; readonly message: string; readonly scene?: string | undefined; readonly checkedAt?: number | undefined };

export interface ModerationPort {
  checkInput(input: ModerationInputRequest): Promise<ModerationDecision>;
  checkOutput(output: ModerationOutputRequest): Promise<ModerationDecision>;
}
export interface ModerationEnforcementOptions {
  readonly rejectMinorRisk?: boolean | undefined;
}
export type ModerationEnforcement =
  | { readonly allowed: true; readonly outcome: 'allow'; readonly minorRisk: boolean; readonly scene?: string | undefined }
  | { readonly allowed: false; readonly outcome: 'reject' | 'error'; readonly code: 'CONTENT_POLICY_REJECTED' | 'MODERATION_UNAVAILABLE';
      readonly reason: string; readonly categories?: readonly string[] | undefined; readonly minorRisk: boolean; readonly scene?: string | undefined };

export interface ModerationRecord {
  readonly outcome: 'allow' | 'reject' | 'error';
  readonly scene: string;
  readonly checkedAt: number;
  readonly minorRisk: boolean;
  readonly categories?: string[] | undefined;
  readonly imageHashes: string[];
  readonly reason?: string | undefined;
}

export interface KieModerationPortOptions {
  readonly apiKey: string;
  readonly scene?: string | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly timeoutMs?: number | undefined;
  readonly pollIntervalMs?: number | undefined;
  readonly maxPollAttempts?: number | undefined;
  readonly now?: (() => number) | undefined;
  readonly uploadPath?: string | undefined;
}

interface KieTransportContext {
  readonly headers: Record<string, string>;
  readonly scene: string;
  readonly fetchImpl: typeof fetch;
  readonly pollIntervalMs: number;
  readonly maxPollAttempts: number;
  readonly now: () => number;
  readonly uploadPath: string;
}

const KIE_UPLOAD_URL = 'https://kieai.redpandaai.co/api/file-base64-upload';
const KIE_CREATE_TASK_URL = 'https://api.kie.ai/api/v1/jobs/createTask';
const KIE_RECORD_INFO_URL = 'https://api.kie.ai/api/v1/jobs/recordInfo?taskId=';
const EXT_BY_MIME: Readonly<Record<string, string>> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const ALLOW_WORDS = new Set(['allow', 'allowed', 'pass', 'passed', 'safe', 'ok', 'clean']);
const REJECT_WORDS = new Set(['block', 'blocked', 'reject', 'rejected', 'deny', 'denied', 'unsafe', 'flagged', 'fail', 'failed']);
const VERDICT_KEYS = ['decision', 'action', 'verdict', 'status', 'blocked', 'rejected', 'flagged', 'is_nsfw', 'isNsfw', 'nsfw', 'safe', 'allowed', 'passed'];

export const sha256Hex = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

export function hashModerationImages(images: readonly ModerationImage[]): string[] {
  return images.map(img => img.b64 !== undefined ? sha256Hex(Buffer.from(img.b64, 'base64')) : sha256Hex(Buffer.from(img.url ?? '', 'utf8')));
}

export function enforceModeration(
  decision: ModerationDecision | null | undefined,
  options?: ModerationEnforcementOptions,
): ModerationEnforcement {
  if (!decision || typeof decision !== 'object') {
    return { allowed: false, outcome: 'error', code: 'MODERATION_UNAVAILABLE', reason: 'Moderation decision missing', minorRisk: false };
  }
  const sceneProp = decision.scene ? { scene: decision.scene } : {};
  if (decision.outcome === 'allow') {
    const minorRisk = decision.minorRisk === true;
    if (options?.rejectMinorRisk && minorRisk) {
      return { allowed: false, outcome: 'reject', code: 'CONTENT_POLICY_REJECTED', reason: 'minor_risk', minorRisk: true, ...sceneProp };
    }
    return { allowed: true, outcome: 'allow', minorRisk, ...sceneProp };
  }
  if (decision.outcome === 'reject') {
    return { allowed: false, outcome: 'reject', code: 'CONTENT_POLICY_REJECTED',
      reason: decision.reason || 'Content policy rejected',
      ...(decision.categories ? { categories: decision.categories } : {}),
      minorRisk: decision.minorRisk === true, ...sceneProp };
  }
  const message = decision.outcome === 'error' ? decision.message : 'Unexpected moderation outcome';
  return { allowed: false, outcome: 'error', code: 'MODERATION_UNAVAILABLE', reason: message || 'Moderation service unavailable', minorRisk: false, ...sceneProp };
}

export function buildModerationRecord(
  decision: ModerationDecision,
  imageHashes: readonly string[],
  nowMs: number,
  fallbackScene = DEFAULT_MODERATION_SCENE,
): ModerationRecord {
  const scene = decision.scene ?? fallbackScene;
  const checkedAt = decision.checkedAt ?? nowMs;
  const hashes = [...imageHashes];
  if (decision.outcome === 'allow') {
    return { outcome: 'allow', scene, checkedAt, minorRisk: decision.minorRisk === true, imageHashes: hashes };
  }
  if (decision.outcome === 'reject') {
    return { outcome: 'reject', scene, checkedAt, minorRisk: decision.minorRisk === true,
      ...(decision.categories?.length ? { categories: [...decision.categories] } : {}),
      imageHashes: hashes, reason: decision.reason };
  }
  return { outcome: 'error', scene, checkedAt, minorRisk: false, imageHashes: hashes, reason: decision.message };
}

export async function runInputModeration(port: ModerationPort, input: ModerationInputRequest, now = Date.now): Promise<ModerationDecision> {
  try { return await port.checkInput(input); }
  catch (error) { return { outcome: 'error', message: error instanceof Error ? error.message : 'Input moderation failed', checkedAt: now() }; }
}

export async function runOutputModeration(port: ModerationPort, output: ModerationOutputRequest, now = Date.now): Promise<ModerationDecision> {
  try { return await port.checkOutput(output); }
  catch (error) { return { outcome: 'error', message: error instanceof Error ? error.message : 'Output moderation failed', checkedAt: now() }; }
}

export function createFailClosedModerationPort(message: string, scene = DEFAULT_MODERATION_SCENE, now = Date.now): ModerationPort {
  const fail = async (): Promise<ModerationDecision> => ({ outcome: 'error', message, scene, checkedAt: now() });
  return { checkInput: fail, checkOutput: fail };
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;

function unwrapModerationPayload(raw: unknown): Record<string, unknown> | null {
  let value = raw;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return null; }
  }
  const obj = asRecord(value);
  if (!obj) return null;
  if (VERDICT_KEYS.some(key => key in obj)) return obj;
  for (const wrapper of ['result', 'moderation', 'output', 'resultObject', 'data']) {
    const nested = asRecord(obj[wrapper]);
    if (nested) return nested;
  }
  return obj;
}

function extractCategories(obj: Record<string, unknown>): string[] | undefined {
  for (const key of ['categories', 'labels', 'flags', 'reasons']) {
    const val = obj[key];
    if (Array.isArray(val)) {
      const items = val.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map(v => v.trim());
      if (items.length) return items;
    }
    const map = asRecord(val);
    if (map) {
      const flagged = Object.entries(map).filter(([, active]) => active === true).map(([name]) => name);
      if (flagged.length) return flagged;
    }
  }
  return undefined;
}

function extractMinorRisk(obj: Record<string, unknown>): boolean {
  if (obj.minor_risk === true || obj.minorRisk === true) return true;
  return Array.isArray(obj.faces) && obj.faces.some(face => {
    const entry = asRecord(face);
    return entry?.minor_risk === true || entry?.minorRisk === true;
  });
}

function parseModerationVerdict(obj: Record<string, unknown>): 'allow' | 'reject' | null {
  for (const key of ['blocked', 'rejected', 'flagged', 'is_nsfw', 'isNsfw', 'nsfw']) {
    if (obj[key] === true) return 'reject';
  }
  for (const key of ['safe', 'allowed', 'passed']) {
    if (obj[key] === false) return 'reject';
  }
  for (const key of ['decision', 'action', 'verdict', 'status']) {
    const val = obj[key];
    if (typeof val !== 'string') continue;
    const norm = val.trim().toLowerCase();
    if (REJECT_WORDS.has(norm)) return 'reject';
    if (ALLOW_WORDS.has(norm)) return 'allow';
  }
  for (const key of ['blocked', 'rejected', 'flagged', 'is_nsfw', 'isNsfw', 'nsfw']) {
    if (obj[key] === false) return 'allow';
  }
  for (const key of ['safe', 'allowed', 'passed']) {
    if (obj[key] === true) return 'allow';
  }
  return null;
}

function parseModerationResult(raw: unknown, scene: string, checkedAt: number): ModerationDecision {
  const obj = unwrapModerationPayload(raw);
  if (!obj) return { outcome: 'error', message: 'Moderation result could not be parsed', scene, checkedAt };
  const verdict = parseModerationVerdict(obj);
  if (!verdict) return { outcome: 'error', message: 'Moderation result missing verdict', scene, checkedAt };
  const minorRisk = extractMinorRisk(obj);
  const categories = extractCategories(obj);
  if (verdict === 'allow') return { outcome: 'allow', minorRisk, scene, checkedAt };
  const text = [obj.reason, obj.message, obj.detail].find((v): v is string => typeof v === 'string' && v.trim().length > 0);
  const reason = text?.trim() || categories?.join(', ') || 'Content policy rejected';
  return { outcome: 'reject', reason, ...(categories ? { categories } : {}), minorRisk, scene, checkedAt };
}

async function uploadModerationImage(
  b64: string,
  contentType: string | undefined,
  ctx: KieTransportContext,
  signal: AbortSignal,
): Promise<{ readonly status: 'ok'; readonly url: string } | { readonly status: 'error'; readonly message: string }> {
  const mime = detectImageMimeFromB64(b64) ?? (contentType && EXT_BY_MIME[contentType] ? contentType : null);
  const ext = mime ? EXT_BY_MIME[mime] : undefined;
  if (!ext) return { status: 'error', message: 'Unsupported moderation image format' };
  const response = await ctx.fetchImpl(KIE_UPLOAD_URL, {
    method: 'POST', redirect: 'error', headers: ctx.headers, signal,
    body: JSON.stringify({ base64Data: b64, uploadPath: ctx.uploadPath, fileName: `${randomUUID()}.${ext}` }),
  });
  if (!response.ok) return { status: 'error', message: `Moderation image upload HTTP ${response.status}` };
  const body = asRecord(await response.json());
  if (body?.code !== 200) return { status: 'error', message: `Moderation image upload failed (code ${String(body?.code)})` };
  const parsed = segmentUrlSchema.safeParse(asRecord(body.data)?.downloadUrl);
  return parsed.success ? { status: 'ok', url: parsed.data } : { status: 'error', message: 'Moderation upload URL is invalid' };
}

async function pollModerationTask(taskId: string, ctx: KieTransportContext, signal: AbortSignal): Promise<ModerationDecision> {
  const url = KIE_RECORD_INFO_URL + encodeURIComponent(taskId);
  for (let attempt = 0; attempt < ctx.maxPollAttempts; attempt += 1) {
    if (signal.aborted) return { outcome: 'error', message: 'Moderation polling aborted', scene: ctx.scene, checkedAt: ctx.now() };
    const response = await ctx.fetchImpl(url, { method: 'GET', redirect: 'error', headers: ctx.headers, signal });
    if (!response.ok) return { outcome: 'error', message: `KIE moderation status HTTP ${response.status}`, scene: ctx.scene, checkedAt: ctx.now() };
    const body = asRecord(await response.json());
    const data = body?.code === 200 ? asRecord(body.data) : null;
    if (!data) return { outcome: 'error', message: `KIE moderation status code ${String(body?.code)}`, scene: ctx.scene, checkedAt: ctx.now() };
    if (data.state === 'fail') {
      const msg = typeof data.failMsg === 'string' && data.failMsg.trim() ? data.failMsg.trim() : 'KIE moderation task failed';
      return { outcome: 'error', message: msg, scene: ctx.scene, checkedAt: ctx.now() };
    }
    if (data.state === 'success') {
      const raw = data.resultJson ?? data.resultObject ?? data.response;
      return parseModerationResult(raw, ctx.scene, ctx.now());
    }
    if (data.state !== 'waiting' && data.state !== 'queuing' && data.state !== 'generating') {
      return { outcome: 'error', message: 'KIE moderation returned unknown task state', scene: ctx.scene, checkedAt: ctx.now() };
    }
    if (ctx.pollIntervalMs > 0 && attempt + 1 < ctx.maxPollAttempts) await sleep(ctx.pollIntervalMs, undefined, { signal });
  }
  return { outcome: 'error', message: 'KIE moderation timed out', scene: ctx.scene, checkedAt: ctx.now() };
}

async function moderateImageUrl(imageUrl: string, ctx: KieTransportContext, signal: AbortSignal): Promise<ModerationDecision> {
  const response = await ctx.fetchImpl(KIE_CREATE_TASK_URL, {
    method: 'POST', redirect: 'error', headers: ctx.headers, signal,
    body: JSON.stringify({ model: 'kie/nsfw-moderation', input: { image_url: imageUrl, scene: ctx.scene } }),
  });
  if (!response.ok) return { outcome: 'error', message: `KIE moderation HTTP ${response.status}`, scene: ctx.scene, checkedAt: ctx.now() };
  const body = asRecord(await response.json());
  const data = body?.code === 200 ? asRecord(body.data) : null;
  if (!data) return { outcome: 'error', message: `KIE moderation code ${String(body?.code)}`, scene: ctx.scene, checkedAt: ctx.now() };
  if (typeof data.taskId === 'string' && data.taskId.length > 0) return pollModerationTask(data.taskId, ctx, signal);
  return parseModerationResult(data.resultJson ?? data, ctx.scene, ctx.now());
}

async function checkImageWithKie(
  image: ModerationImage,
  ctx: KieTransportContext,
  timeoutMs: number,
): Promise<ModerationDecision> {
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    let url = image.url && segmentUrlSchema.safeParse(image.url).success ? image.url : undefined;
    if (!url) {
      if (!image.b64) return { outcome: 'error', message: 'Missing image payload for moderation', scene: ctx.scene, checkedAt: ctx.now() };
      const uploaded = await uploadModerationImage(image.b64, image.contentType, ctx, signal);
      if (uploaded.status === 'error') return { outcome: 'error', message: uploaded.message, scene: ctx.scene, checkedAt: ctx.now() };
      url = uploaded.url;
    }
    return await moderateImageUrl(url, ctx, signal);
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Moderation check failed';
    return { outcome: 'error', message: msg, scene: ctx.scene, checkedAt: ctx.now() };
  }
}

export function kieModerationPort(options: KieModerationPortOptions): ModerationPort {
  const scene = options.scene?.trim() || DEFAULT_MODERATION_SCENE;
  const now = options.now ?? Date.now;
  if (!options.apiKey.trim()) return createFailClosedModerationPort('KIE moderation API key is missing', scene, now);
  const timeoutMs = options.timeoutMs ?? 15_000;
  const ctx: KieTransportContext = {
    headers: { Authorization: `Bearer ${options.apiKey}`, 'Content-Type': 'application/json' },
    scene, fetchImpl: options.fetchImpl ?? fetch, pollIntervalMs: options.pollIntervalMs ?? 200,
    maxPollAttempts: options.maxPollAttempts ?? 40, now, uploadPath: options.uploadPath ?? 'heituz/moderation',
  };
  return {
    async checkInput(input): Promise<ModerationDecision> {
      if (input.images.length === 0) return { outcome: 'allow', minorRisk: false, scene, checkedAt: now() };
      let anyMinorRisk = false;
      for (const image of input.images) {
        const decision = await checkImageWithKie(image, ctx, timeoutMs);
        if (decision.outcome === 'error') return decision;
        anyMinorRisk = anyMinorRisk || decision.minorRisk === true;
        if (decision.outcome === 'reject') return { ...decision, minorRisk: anyMinorRisk };
      }
      return { outcome: 'allow', minorRisk: anyMinorRisk, scene, checkedAt: now() };
    },
    async checkOutput(output): Promise<ModerationDecision> {
      if (output.bytes.byteLength === 0) return { outcome: 'error', message: 'Empty output image for moderation', scene, checkedAt: now() };
      const image: ModerationImage = { b64: Buffer.from(output.bytes).toString('base64'), contentType: output.contentType, url: output.imageUrl };
      return checkImageWithKie(image, ctx, timeoutMs);
    },
  };
}
