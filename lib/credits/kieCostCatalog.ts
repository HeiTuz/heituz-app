export interface CatalogRequest {
  modelId: string; resolution: string; mode?: 'standard' | 'draft';
  outputDurationMs?: number; hasInputVideo?: boolean; inputVideoDurationMs?: number; modifiers?: string[];
}
export const KIE_COST_CATALOG = Object.freeze([
  {id:'gpt-image-2',label:'GPT Image 2',providerModelId:'gpt-image-2-text-to-image',kind:'image',executable:true,
    costs:{'1K':30000,'2K':50000,'4K':80000},source:'https://kie.ai/gpt-image-2'},
  {id:'gpt-image-2-5-sunburst',label:'GPT Image 2.5 Sunburst',providerModelId:'gpt-image-2-5-sunburst-text-to-image',kind:'image',executable:true,
    costs:{'1K':30000,'2K':50000,'4K':80000},source:'https://kie.ai/gpt-image-2-5'},
  {id:'nano-banana-2',label:'Nano Banana 2',providerModelId:'nano-banana-2',kind:'image',executable:false,
    costs:{'1K':40000,'2K':60000,'4K':90000},source:'https://kie.ai/nano-banana-2'},
  {id:'nano-banana-pro',label:'Nano Banana Pro',providerModelId:'nano-banana-pro',kind:'image',executable:false,
    costs:{'1K':90000,'2K':90000,'4K':120000},source:'https://kie.ai/nano-banana-pro'},
  {id:'seedance-2-5',label:'Seedance 2.5',providerModelId:'bytedance/seedance-2-5',kind:'video',executable:false,
    costs:{'480p':140000,'720p':315000,'1080p':790000},withVideo:{'480p':85000,'720p':190000,'1080p':475000},
    source:'https://kie.ai/seedance-2-5'},
  // Grok Imagine 1.5: 2.4 KIE/s ($0.012/s) at 480p, 4.5 KIE/s ($0.0225/s) at 720p. 6s 720p = $0.135 -> 4 credits (34.56% margin).
  {id:'grok-imagine-lite',label:'Grok Imagine Lite',providerModelId:'grok-imagine/image-to-video',kind:'video',executable:true,
    costs:{'480p':12000,'720p':22500},source:'https://kie.ai/grok-imagine'},
  // 8 KIE credits/s x $0.005 = $0.04/s (768p) + 4 KIE credits ($0.02) per reference image. 4s + 1 img = $0.18 -> 4 credits.
  {id:'minimax-h3',label:'MiniMax H3',providerModelId:'minimax-h3/image-to-video',kind:'video',executable:true,
    costs:{'768p':40000,'2K':65000},imageFeeMicros:20000,source:'https://kie.ai/minimax-h3'},
  // 9 KIE credits/s x $0.005 = $0.045/s (720p), native audio included. 4s = $0.18 -> 4 credits.
  {id:'gemini-omni-flash-1-2',label:'Gemini Omni 1.2 Flash',providerModelId:'google/gemini-omni-flash-1-2',kind:'video',executable:true,
    costs:{'360p':20000,'720p':45000,'1080p':50000,'4k':110000},source:'https://kie.ai/gemini-omni-flash-1-2'},
].map(row=>Object.freeze({...row,costs:Object.freeze(row.costs),...('withVideo' in row?{withVideo:Object.freeze(row.withVideo)}:{})})));
export const KIE_COST_VERIFIED_DATE='2026-10-11';
export function catalogCost(input: CatalogRequest) {
  const allowed=['modelId','resolution','mode','outputDurationMs','hasInputVideo','inputVideoDurationMs','modifiers'];
  if(Object.keys(input).some(k=>!allowed.includes(k))||(input.mode!==undefined&&input.mode!=='standard')
    ||(input.modifiers!==undefined&&(!Array.isArray(input.modifiers)||input.modifiers.length)))throw Error('CREDIT_PRICING_UNAVAILABLE');
  const row=KIE_COST_CATALOG.find(model=>model.id===input.modelId);
  if(!row)throw Error('CREDIT_PRICING_UNAVAILABLE');
  const rates=row.costs as Record<string,number>,rate=rates[input.resolution];
  if(!rate)throw Error('CREDIT_PRICING_UNAVAILABLE');
  if(row.kind==='image') {
    if(input.outputDurationMs!==undefined||input.inputVideoDurationMs!==undefined||input.hasInputVideo!==undefined)throw Error('CREDIT_PRICING_UNAVAILABLE');
    return {row,amountMicros:rate,billedDurationMs:null};
  }
  const output=input.outputDurationMs,hasVideo=input.hasInputVideo??false,total=input.inputVideoDurationMs??0;
  if(!Number.isSafeInteger(output)||output!<4000||output!>30000||typeof hasVideo!=='boolean'
    ||!Number.isSafeInteger(total)||total<0||total>30000||(!hasVideo&&total!==0)||(hasVideo&&total<=0))throw Error('CREDIT_PRICING_UNAVAILABLE');
  const billedDurationMs=output!+total;
  const actualRate=hasVideo?(row.withVideo as Record<string,number>|undefined)?.[input.resolution]:rate;
  const imageFee='imageFeeMicros' in row&&typeof row.imageFeeMicros==='number'?row.imageFeeMicros:0;
  if(!actualRate||!Number.isSafeInteger(actualRate*billedDurationMs/1000+imageFee))throw Error('CREDIT_PRICING_UNAVAILABLE');
  return {row,amountMicros:actualRate*billedDurationMs/1000+imageFee,billedDurationMs};
}
