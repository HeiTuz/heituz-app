import { ENROLLMENT_SHEET_MAX_B64_BYTES } from '../../shared/cloud/enrollment.js';
import { cloudInputFromFal } from './falInput.js';
import { readFalSize } from '../fal/size.js';
import { detectImageMimeFromB64 } from '../refs.js';

// shortcut: 1단계는 Seedream 5.5 한 모델만 연다. 모델을 더 열 때는 KIE 문서로 필드를 확인한 뒤 이 집합과 아래 규칙을 함께 고친다.
export const KIE_CREDIT_MODELS: ReadonlySet<string> = new Set(['seedream-5-5']);
// lib/kie/schema.ts(8f0f2086)의 KIE_SEEDREAM_RATIOS에서 auto만 뺀 값이다. lib/kie를 import하면 경로 게이트가 깨져 복사했다.
const KIE_RATIOS: ReadonlySet<string> = new Set(['1:1', '4:3', '3:4', '16:9', '9:16', '2:3', '3:2', '21:9']);
const KIE_TIERS: ReadonlySet<string> = new Set(['1K', '1.5K', '2K']);
// 클라우드 작업 계약(shared/cloud/jobs.ts images.max(10))과 같은 값이다.
const REFERENCE_MAX = 10;
const KIE_MIMES: ReadonlySet<string> = new Set(['image/jpeg', 'image/png', 'image/webp']);

export interface KieTask {
  readonly model: string;
  readonly input: Record<string, unknown>;
  /** 참조 이미지 base64. 업로드 뒤 포트가 imageField(기본 image_urls)로 바꾼다. */
  readonly images: readonly string[];
  readonly imageField?: 'image_urls' | 'first_frame_url';
}

export const KIE_QUICK_ANIMATE_ENDPOINT = 'grok-imagine/image-to-video';
export const KIE_MINIMAX_H3_ENDPOINT = 'minimax-h3/image-to-video';
export const KIE_GEMINI_OMNI_ENDPOINT = 'google/gemini-omni-flash-1-2';
const QUICK_ANIMATE_URI = /^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/;

/** Quick Animate(Grok Imagine 1.5 6초 720p / 구버전 480p) 전용 매핑. 필드가 하나라도 다르면 null이다. */
function quickAnimateTaskOf(payload: unknown): KieTask | null {
  const body = payload as Record<string, unknown> | null;
  if (!body || typeof body !== 'object') return null;
  const { prompt, image_urls: uris, duration, mode, resolution } = body;
  if (typeof prompt !== 'string' || prompt.trim().length < 5 || prompt.length > 5000) return null;
  if (duration !== '6' || mode !== 'normal' || (resolution !== '720p' && resolution !== '480p')) return null;
  if (!Array.isArray(uris) || uris.length !== 1 || typeof uris[0] !== 'string') return null;
  const b64 = QUICK_ANIMATE_URI.exec(uris[0])?.[1];
  if (!b64 || !KIE_MIMES.has(detectImageMimeFromB64(b64) ?? '')) return null;
  return { model: KIE_QUICK_ANIMATE_ENDPOINT, images: [b64], input: { prompt, duration: '6', mode: 'normal', resolution } };
}

/** Quick Animate(MiniMax H3 4초 768P) 전용 매핑. 공식 OpenAPI(first_frame_url, integer duration, uppercase 768P)를 따른다. */
function minimaxH3TaskOf(payload: unknown): KieTask | null {
  const body = payload as Record<string, unknown> | null;
  if (!body || typeof body !== 'object') return null;
  const { prompt, first_frame_url: firstFrameUri, duration, resolution } = body;
  if (typeof prompt !== 'string' || prompt.trim().length < 5 || prompt.length > 5000) return null;
  if (duration !== 4 || resolution !== '768P') return null;
  if (typeof firstFrameUri !== 'string') return null;
  const b64 = QUICK_ANIMATE_URI.exec(firstFrameUri)?.[1];
  if (!b64 || !KIE_MIMES.has(detectImageMimeFromB64(b64) ?? '')) return null;
  return {
    model: KIE_MINIMAX_H3_ENDPOINT,
    images: [b64],
    imageField: 'first_frame_url',
    input: { prompt, duration: 4, resolution: '768P' },
  };
}

/** Quick Animate(Gemini Omni 1.2 Flash 4초 720p) 전용 매핑. 공식 OpenAPI(Mode B: first_frame_url, integer duration, aspect_ratio auto, lowercase 720p)를 따른다. */
function geminiOmniTaskOf(payload: unknown): KieTask | null {
  const body = payload as Record<string, unknown> | null;
  if (!body || typeof body !== 'object') return null;
  const { prompt, first_frame_url: firstFrameUri, duration, resolution, aspect_ratio: aspectRatio } = body;
  if (typeof prompt !== 'string' || prompt.trim().length < 5 || prompt.length > 5000) return null;
  if (duration !== 4 || resolution !== '720p' || aspectRatio !== 'auto') return null;
  if (typeof firstFrameUri !== 'string') return null;
  const b64 = QUICK_ANIMATE_URI.exec(firstFrameUri)?.[1];
  if (!b64 || !KIE_MIMES.has(detectImageMimeFromB64(b64) ?? '')) return null;
  return {
    model: KIE_GEMINI_OMNI_ENDPOINT,
    images: [b64],
    imageField: 'first_frame_url',
    input: { prompt, duration: 4, resolution: '720p', aspect_ratio: 'auto' },
  };
}

/** KIE 표에 맞는 크레딧 요청이면 KIE 작업 본문을, 아니면 null(= fal로 보낸다)을 돌려준다. 던지지 않는다. */
export function kieTaskOf(endpointId: string, payload: unknown): KieTask | null {
  if (endpointId === KIE_GEMINI_OMNI_ENDPOINT) return geminiOmniTaskOf(payload);
  if (endpointId === KIE_MINIMAX_H3_ENDPOINT) return minimaxH3TaskOf(payload);
  if (endpointId === KIE_QUICK_ANIMATE_ENDPOINT) return quickAnimateTaskOf(payload);
  try {
    const input = cloudInputFromFal(endpointId, payload, { maxImageB64Bytes: ENROLLMENT_SHEET_MAX_B64_BYTES }), size = readFalSize(input.size);
    if (!KIE_CREDIT_MODELS.has(input.modelId) || !size || !KIE_RATIOS.has(size.ratio) || !KIE_TIERS.has(size.tier)) return null;
    if (input.format !== 'png' || input.prompt.trim().length < 5 || input.prompt.length > 5000) return null;
    const images = input.images.map(image => image.b64);
    if (images.length > REFERENCE_MAX || images.some(b64 => !KIE_MIMES.has(detectImageMimeFromB64(b64) ?? ''))) return null;
    return { model: images.length ? 'seedream/5-5-image-to-image' : 'seedream/5-5-text-to-image', images,
      input: { prompt: input.prompt, aspect_ratio: size.ratio, size: size.tier, output_format: 'png', nsfw_checker: true } };
  } catch { return null; }
}

/** kieTaskOf가 null로 돌릴 요청을 계획 단계에서 미리 거른다(제출 때 가서 거절되지 않게). 문제가 없으면 null. */
export function kieTableProblem(input: { size?: unknown; format?: string; prompt?: string; imageCount?: number }): 'size' | 'input' | null {
  if ('size' in input) {
    const size = readFalSize(input.size);
    if (!size || !KIE_RATIOS.has(size.ratio) || !KIE_TIERS.has(size.tier)) return 'size';
  }
  if (input.format !== undefined && input.format !== 'png') return 'input';
  if (input.prompt !== undefined && (input.prompt.trim().length < 5 || input.prompt.length > 5000)) return 'input';
  if (input.imageCount !== undefined && input.imageCount > REFERENCE_MAX) return 'input';
  return null;
}
