import { MAX_MESSAGE_CHARS } from '../promptBuilder/constants.js';
import { MpwError } from './service.js';
import type { PromptBuilderAttachment } from '../promptBuilder/types.js';
import type { MpwDirection } from './target.js';

export type MpwReference = { dataUrl: string; role: string; name?: string; notes?: string };
export const MAX_MPW_REFERENCES = 6;
export const MAX_LEGACY_MPW_REFERENCES = 5; // The sixth attachment is the installed policy.
export const MAX_MPW_REFERENCE_BYTES = 5 * 1024 * 1024;
export const MAX_LEGACY_MPW_BODY_BYTES = Math.ceil(MAX_LEGACY_MPW_REFERENCES * MAX_MPW_REFERENCE_BYTES / 3) * 4 + 131072;
const invalid = () => new MpwError('MPW_INVALID_REFERENCE', '참조 이미지의 형식·크기·개수 또는 역할을 확인하세요. 생성은 실행되지 않았습니다.');

export function referenceImageInfo(dataUrl: unknown): { mimeType: string; size: number; base64: string } {
  if (typeof dataUrl !== 'string' || dataUrl.length > Math.ceil(MAX_MPW_REFERENCE_BYTES / 3) * 4 + 40) throw invalid();
  const comma = dataUrl.indexOf(','), header = dataUrl.slice(0, comma), base64 = dataUrl.slice(comma + 1);
  if (!/^data:image\/(png|jpeg|webp|gif);base64$/.test(header) || !base64.length || base64.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) throw invalid();
  const size = base64.length / 4 * 3 - (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0);
  if (!size || size > MAX_MPW_REFERENCE_BYTES || btoa(atob(base64.slice(-4))) !== base64.slice(-4)) throw invalid();
  const prefix = atob(base64.slice(0, 32)), mimeType = header.slice(5, -7);
  const magic = mimeType === 'image/png' ? prefix.startsWith('\x89PNG\r\n\x1a\n')
    : mimeType === 'image/jpeg' ? prefix.startsWith('\xff\xd8\xff')
    : mimeType === 'image/webp' ? prefix.startsWith('RIFF') && prefix.slice(8, 12) === 'WEBP'
    : prefix.startsWith('GIF87a') || prefix.startsWith('GIF89a');
  if (!magic) throw invalid();
  return { mimeType, size, base64 };
}

/** Validate the entire list before a model/asset request. No slicing, filtering, or deduplication. */
export function validateMpwReferences(raw: unknown, max = MAX_MPW_REFERENCES): MpwReference[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > max) throw invalid();
  return Array.from(raw, value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
    const ref = value as Record<string, unknown>;
    if (Object.keys(ref).some(key => !['dataUrl', 'role', 'name', 'notes'].includes(key))) throw invalid();
    for (const [key, limit] of [['role', 160], ['name', 160], ['notes', 1000]] as const) {
      if (ref[key] !== undefined && (typeof ref[key] !== 'string' || !(ref[key] as string).trim() || (ref[key] as string).length > limit || (ref[key] as string).includes('\0'))) throw invalid();
    }
    if (typeof ref.role !== 'string') throw invalid();
    referenceImageInfo(ref.dataUrl);
    return { dataUrl: ref.dataUrl as string, role: ref.role, ...(ref.name !== undefined ? { name: ref.name as string } : {}), ...(ref.notes !== undefined ? { notes: ref.notes as string } : {}) };
  });
}

export function validMpwInput(value: unknown, references: readonly MpwReference[]): string {
  if (typeof value === 'string' && value.length > MAX_MESSAGE_CHARS) throw new MpwError('MPW_INPUT_TOO_LONG', '입력과 참조 설명의 길이를 줄여 주세요. 원문은 보존했습니다.');
  if (typeof value !== 'string' || value.includes('\0') || (!value.trim() && !references.length)) throw new MpwError('MPW_INVALID_INPUT', '입력 프롬프트나 참조 이미지를 확인하세요. 생성은 실행되지 않았습니다.');
  return value;
}

export function mpwReferenceTask(input: string, references: readonly MpwReference[], direction?: MpwDirection): string {
  if (!references.length) return direction ? JSON.stringify({ input, direction }) : input;
  return JSON.stringify({ input, references: references.map(({ role, name, notes }, index) => ({ index: index + 1, role, ...(name ? { name } : {}), ...(notes ? { notes } : {}) })),
    ...(direction ? { direction } : {}),
    ...(!input.trim() ? { task: 'Analyze the visible content of the attached references and write a faithful image prompt. Do not invent requested changes. If essential reference roles conflict or cannot be determined, return needs-input.' } : {}) });
}

export function mpwImageAttachments(references: readonly MpwReference[]): PromptBuilderAttachment[] {
  return references.map((ref, index) => {
    const { mimeType, size } = referenceImageInfo(ref.dataUrl);
    return { kind: 'image', name: ref.name ?? `Reference ${index + 1}`, mimeType, size, dataUrl: ref.dataUrl };
  });
}
