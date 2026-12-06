import type { GenerateItem } from '../types';
import { parseFalSize } from '../../../lib/fal/size';
import { parseKieSize } from '../../../lib/kie/options';
import { translateStored as t } from '../i18n/translate';

export function isManagedProvider(provider: unknown): boolean {
  return typeof provider === 'string' && /^(kie|fal)(?:$|[:/-])/i.test(provider);
}
export function customerModelLabel(model: string | null | undefined): string {
  if (model === 'gpt-image-2.6-sunburst') return t('settings.imageModel.gpt26Sunburst');
  if (model === 'gpt-image-2-5-sunburst-text-to-image') return 'GPT Image 2.5 Sunburst';
  if (model === 'gpt-image-2-text-to-image') return 'GPT Image 2';
  // Seedream 5.5 ran on KIE until 2026-11-13 (`seedream/5-5-text-to-image`): files and history rows made then keep their name. It runs on fal now.
  if (model === 'seedream/5-5-text-to-image' || model === 'seedream-5-5') return 'Seedream 5.5';
  if (model === 'nano-banana-2') return 'Nano Banana 2';
  if (model && /^(kie|fal)(?:$|[:/-])/i.test(model)) return t('model.imageModel');
  return model ?? '';
}
export function customerFilename(filename: string | undefined): string | undefined {
  // Files Seedream 5.5 made on KIE carry its old id (slash saved as a dash, lib/filename.ts sanitizeComponent).
  return filename?.replace(/gpt-image-2-5-sunburst-text-to-image/gi,'GPT-Image-2.5-Sunburst').replace(/seedream[-/]5-5-text-to-image/gi,'Seedream-5.5').replace(/seedream[-/]5-5-image-to-image/gi,'Seedream-5.5-edit')
    .replace(/gpt-image-2-text-to-image/gi,'GPT-Image-2').replace(/\b(?:kie|fal)(?:[-_:])?/gi,'service-');
}
/** Presentation copy only. Original history, receipts and request routing remain intact. */
export function customerResult(item: GenerateItem): GenerateItem {
  if (!isManagedProvider(item.provider)) return item;
  const kie = parseKieSize(item.size ?? '');
  const fal = item.size?.startsWith('fal:') ? parseFalSize(item.size) : null;
  const size = kie ? `${kie.aspect_ratio} · ${kie.resolution}` : fal ? `${fal.ratio} · ${fal.tier}` : null;
  return {
    image: item.image, url: item.url, filename: customerFilename(item.filename), mediaType: item.mediaType,
    model: customerModelLabel(item.model), size: size ?? item.size,
    prompt: item.prompt, userPrompt: item.userPrompt, composerPrompt: item.composerPrompt,
    revisedPrompt: item.revisedPrompt, actualPrompt: item.actualPrompt,
    composerInsertedPrompts: item.composerInsertedPrompts, format: item.format,
    elapsed: item.elapsed, createdAt: item.createdAt, requestId: item.requestId,
    sessionId: item.sessionId, clientNodeId: item.clientNodeId, refsCount: item.refsCount,
  };
}
export function customerErrorMessage(message: string, traceId?: unknown, managed=false): string {
  if (!managed && !/\b(?:kie|fal)\b|api\.kie\.ai|fal\.run|gpt-image-2(?:-5-sunburst)?-text-to-image|seedream\/5-5-(?:text|image)-to-image/i.test(message)) return message;
  const trace = typeof traceId === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(traceId) ? ` · ${t('model.traceId', { id: traceId })}` : '';
  return `${t('model.serviceUnavailable')}${trace}`;
}
