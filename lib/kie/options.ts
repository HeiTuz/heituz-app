import {KIE_MODEL,KIE_SUNBURST_MODEL,KIE_ASPECT_RATIOS,KIE_SUNBURST_RATIOS,kieModelCombinationSupported,type KieBackground} from './schema.js';
export type KieAspectRatio = typeof KIE_ASPECT_RATIOS[number] | typeof KIE_SUNBURST_RATIOS[number];
export const KIE_RESOLUTIONS = ['1K','2K','4K'] as const;
export type KieResolution = typeof KIE_RESOLUTIONS[number];
export type KieSize = `kie:${KieAspectRatio}:${KieResolution}` | `kie:${KieAspectRatio}:1K:${KieBackground}`
  | `kie-sunburst:${KieAspectRatio}:${KieResolution}` | `kie-sunburst:${KieAspectRatio}:${KieResolution}:${KieBackground}`;
export function kieCombinationSupported(ratio:KieAspectRatio,resolution:KieResolution,model:string=KIE_MODEL) {
  return kieModelCombinationSupported(model,ratio,resolution);
}
export function kieSizeValue(ratio:KieAspectRatio,resolution:KieResolution,background?:KieBackground,model:string=KIE_MODEL):KieSize {
  if(!kieModelCombinationSupported(model,ratio,resolution,background))throw Error('KIE_INPUT_INVALID');
  const prefix=model===KIE_SUNBURST_MODEL?'kie-sunburst':'kie';
  return `${prefix}:${ratio}:${resolution}${background===undefined?'':':'+background}` as KieSize;
}
export function parseKieSize(size:string):{aspect_ratio:KieAspectRatio;resolution:KieResolution;background?:KieBackground}|null {
  const legacy={'1024x1024':'1K','2048x2048':'2K','4096x4096':'4K'} as const;
  if(Object.hasOwn(legacy,size))return {aspect_ratio:'1:1',resolution:legacy[size as keyof typeof legacy]};
  if(size==='auto')return {aspect_ratio:'auto',resolution:'1K'};
  const match=/^(kie|kie-sunburst):(auto|\d+:\d+):(1K|2K|4K)(?::(auto|opaque|transparent))?$/.exec(size);
  if(!match)return null;
  const model=match[1]==='kie-sunburst'?KIE_SUNBURST_MODEL:KIE_MODEL;
  // Parsing allows a ratio awaiting UI reconciliation, but not another model's background encoding.
  const ratios:readonly string[]=model===KIE_SUNBURST_MODEL?KIE_SUNBURST_RATIOS:KIE_ASPECT_RATIOS;
  if(!ratios.includes(match[2]!)
    ||(model===KIE_MODEL&&match[4]&&match[3]!=='1K'))return null;
  return {aspect_ratio:match[2] as KieAspectRatio,resolution:match[3] as KieResolution,...(match[4]?{background:match[4] as KieBackground}:{})};
}
/**
 * A stored KIE size carried to the other KIE model (the node inspector's model pick). Each model's own prefix belongs to it alone, so a size that
 * names the other model is respelled with the new model's prefix; the neutral `kie:` stays, since every model whose table takes the pair accepts it.
 * The ratio is kept as given (the caller has already moved it onto the new model's list). The tier is kept too, unless the new model does not take it
 * with this ratio and background, and then it moves to the nearest tier it takes, downwards first: `tier` names that move so the caller can report it.
 * Null: not a KIE size, or no tier of the model takes the pair.
 */
export function kieSizeForModel(size:string,model:string):{size:string;tier?:{from:KieResolution;to:KieResolution}}|null {
  const match=/^(kie|kie-sunburst):(auto|\d+:\d+):(1K|2K|4K)(?::(auto|opaque|transparent))?$/.exec(size);
  if(!match||(model!==KIE_MODEL&&model!==KIE_SUNBURST_MODEL))return null;
  const ratio=match[2]!,from=match[3] as KieResolution,background=match[4] as KieBackground|undefined;
  const number=(tier:string)=>Number(tier.slice(0,-1));
  const order=[...KIE_RESOLUTIONS.filter(tier=>number(tier)<=number(from)).sort((a,b)=>number(b)-number(a)),
    ...KIE_RESOLUTIONS.filter(tier=>number(tier)>number(from)).sort((a,b)=>number(a)-number(b))];
  const tier=order.find(entry=>kieModelCombinationSupported(model,ratio,entry,background));
  if(tier===undefined)return null;
  const spelled=match[1]==='kie'?'kie':model===KIE_SUNBURST_MODEL?'kie-sunburst':'kie';
  return {size:`${spelled}:${ratio}:${tier}${background===undefined?'':':'+background}`,...(tier===from?{}:{tier:{from,to:tier}})};
}
export function kieSizeOptions(size:string,model:string=KIE_MODEL) {
  if(size.startsWith('kie-sunburst:')&&model!==KIE_SUNBURST_MODEL)return null;
  const options=parseKieSize(size);
  return options&&kieModelCombinationSupported(model,options.aspect_ratio,options.resolution,options.background)?options:null;
}
export function isKieSize(value:unknown):value is KieSize {
  return typeof value==='string'&&/^kie(?:-sunburst)?:/.test(value)
    &&kieSizeOptions(value,value.startsWith('kie-sunburst:')?KIE_SUNBURST_MODEL:KIE_MODEL)!==null;
}
