// Official schema: https://docs.kie.ai/market/gpt/gpt-image-2-text-to-image
export const KIE_MODEL = 'gpt-image-2-text-to-image';
export const KIE_SUNBURST_MODEL = 'gpt-image-2-5-sunburst-text-to-image';
export const KIE_IMAGE_MODELS = [KIE_MODEL,KIE_SUNBURST_MODEL] as const;
// Seedream 5.5 (generation, editing and the layer decomposition) runs on the fal lane (lib/fal/models.ts, lib/fal/layers.ts).
// Sunburst: https://docs.kie.ai/43286810e0 and selected KIE model form.
export const KIE_SUNBURST_RATIOS = ['auto','1:1','3:2','2:3','16:9','9:16','4:3','3:4','21:9','27:16','16:27','9:8','8:9'] as const;
export const KIE_PROMPT_MAX = 20000;
export function kieModelRatios(model:string) {return model===KIE_SUNBURST_MODEL?KIE_SUNBURST_RATIOS:KIE_ASPECT_RATIOS;}
export function kieModelCombinationSupported(model:string,ratio:string,resolution:string,background?:string) {
  if(!(KIE_IMAGE_MODELS as readonly string[]).includes(model)||!(kieModelRatios(model) as readonly string[]).includes(ratio)
    ||!['1K','2K','4K'].includes(resolution)|| (background!==undefined&&!(KIE_BACKGROUNDS as readonly string[]).includes(background)))return false;
  if(model===KIE_SUNBURST_MODEL)return resolution==='1K'||!['27:16','16:27','9:8','8:9'].includes(ratio);
  return !(resolution!=='1K'&&(['3:1','1:3','9:21'].includes(ratio)||background!==undefined))
    && !(resolution==='2K'&&['5:4','4:5'].includes(ratio));
}
export const KIE_BACKGROUNDS = ['auto', 'opaque', 'transparent'] as const;
export type KieBackground = typeof KIE_BACKGROUNDS[number];
export const KIE_ASPECT_RATIOS = ['auto', '1:1', '3:2', '2:3', '4:3', '3:4', '5:4', '4:5',
  '16:9', '9:16', '2:1', '1:2', '3:1', '1:3', '21:9', '9:21'] as const;
export interface KieImageInput {
  model?: string; prompt: string; aspect_ratio?: string; resolution?: '1K' | '2K' | '4K';
  background?: KieBackground;
}
export function kieImagePayload(input: KieImageInput) {
  if (!input.prompt.trim() || input.prompt.length > KIE_PROMPT_MAX) throw new Error('KIE_INPUT_INVALID');
  const ratio = input.aspect_ratio ?? 'auto', resolution = input.resolution ?? '1K';
  const model=input.model??KIE_MODEL;
  if(!kieModelCombinationSupported(model,ratio,resolution,input.background))throw new Error('KIE_INPUT_INVALID');
  return { model, input: { prompt: input.prompt, aspect_ratio: ratio, resolution,
    ...(input.background === undefined ? {} : { background: input.background }) } };
}

