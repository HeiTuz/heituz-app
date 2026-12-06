/**
 * Portable input snapshot allowlist. Runtime outputs, media and credentials are excluded. A draft the create form made holds only the
 * options it bound (no `version`, no presets, no inserted prompts, and no `requestOptions` on a lane that binds none): it is
 * written out in the full shape, so a saved template reads like any other.
 */
export function portableWorkflowDraft(value:unknown):Record<string,unknown>|undefined {
 if(!value||typeof value!=='object'||Array.isArray(value))return;
 const data=value as Record<string,unknown>;
 const presets=data.presetIds??[],prompts=data.insertedPrompts??[];
 if((data.version!==undefined&&data.version!==1)||!Array.isArray(presets)||presets.length>100||!Array.isArray(prompts)||prompts.length>100)return;
 const text=(v:unknown,max:number)=>typeof v==='string'&&v.length<=max?v:undefined;
 const presetIds=presets.map(v=>text(v,128));if(presetIds.some(v=>v===undefined))return;
 const insertedPrompts=[];
 for(const entry of prompts){
  if(!entry||typeof entry!=='object'||Array.isArray(entry))return;
  const p=entry as Record<string,unknown>,id=text(p.id,128),name=text(p.name,200),input=text(p.text,20000);
  if(id===undefined||name===undefined||input===undefined)return;
  insertedPrompts.push({id,name,text:input,...(p.placement==='before'||p.placement==='after'?{placement:p.placement}:{})});
 }
 const options=data.requestOptions??{};
 if(!options||typeof options!=='object'||Array.isArray(options))return;
 const source=options as Record<string,unknown>,requestOptions:Record<string,unknown>={};
 for(const key of ['quality','size','format','moderation','imageToolModel','reasoningEffort']){
  const v=text(source[key],120);if(v!==undefined)requestOptions[key]=v;
 }
 if(typeof source.webSearchEnabled==='boolean')requestOptions.webSearchEnabled=source.webSearchEnabled;
 if(typeof source.seed==='number'&&Number.isSafeInteger(source.seed)&&source.seed>=0)requestOptions.seed=source.seed;
 return {version:1,presetIds,insertedPrompts,requestOptions,promptMode:data.promptMode==='direct'?'direct':'auto'};
}
