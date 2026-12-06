import { createHash } from 'node:crypto';
import { constants, openSync, fstatSync, readFileSync, closeSync } from 'node:fs';
import { join } from 'node:path';
import { KIE_COST_CATALOG, KIE_COST_VERIFIED_DATE, catalogCost, type CatalogRequest } from './kieCostCatalog.js';
export interface DevelopmentPolicyConfig {
  targetDirectMarginBps:number; usdKrw:number; vatBps:number; pgBps:number;
  imageStorageKrw:number; videoStorageKrw:number;
  plans:{id:string;grossPriceKrw:number;baseCredits:number;bonusCredits:number}[];
}
export const DEFAULT_DEVELOPMENT_CONFIG:DevelopmentPolicyConfig={targetDirectMarginBps:4000,usdKrw:1500,vatBps:1000,pgBps:330,
  imageStorageKrw:5,videoStorageKrw:20,plans:[
    {id:'starter',grossPriceKrw:9900,baseCredits:600,bonusCredits:0},{id:'basic',grossPriceKrw:24900,baseCredits:1700,bonusCredits:0},
    {id:'pro',grossPriceKrw:54900,baseCredits:4000,bonusCredits:0},{id:'expert',grossPriceKrw:99000,baseCredits:8000,bonusCredits:0}]};
function invalid():never {throw Error('CREDIT_DEVELOPMENT_POLICY_INVALID');}
function integer(value:unknown,min:number,max=1_000_000_000):number {
  return typeof value==='number'&&Number.isSafeInteger(value)&&value>=min&&value<=max?value:invalid();
}
export function validateDevelopmentConfig(value:unknown):DevelopmentPolicyConfig {
  if(!value||typeof value!=='object'||Array.isArray(value))return invalid();
  const raw=value as Record<string,unknown>,names=Object.keys(DEFAULT_DEVELOPMENT_CONFIG);
  if(Object.keys(raw).some(k=>!names.includes(k)))return invalid();
  const merged={...structuredClone(DEFAULT_DEVELOPMENT_CONFIG),...raw} as DevelopmentPolicyConfig;
  const result={targetDirectMarginBps:integer(merged.targetDirectMarginBps,1,9999),usdKrw:integer(merged.usdKrw,1),
    vatBps:integer(merged.vatBps,0,10000),pgBps:integer(merged.pgBps,0,9999),imageStorageKrw:integer(merged.imageStorageKrw,0),
    videoStorageKrw:integer(merged.videoStorageKrw,0),plans:[] as DevelopmentPolicyConfig['plans']};
  if(!Array.isArray(merged.plans)||!merged.plans.length||merged.plans.length>20)return invalid();
  result.plans=merged.plans.map(plan=>{
    if(!plan||typeof plan.id!=='string'||!/^[-a-z0-9]{1,40}$/.test(plan.id)
      ||Object.keys(plan).some(k=>!['id','grossPriceKrw','baseCredits','bonusCredits'].includes(k)))return invalid();
    return {id:plan.id,grossPriceKrw:integer(plan.grossPriceKrw,1),baseCredits:integer(plan.baseCredits,1),bonusCredits:integer(plan.bonusCredits,0)};
  });
  if(new Set(result.plans.map(p=>p.id)).size!==result.plans.length
    ||10000n*BigInt(10000-result.targetDirectMarginBps)-BigInt(result.pgBps)*BigInt(10000+result.vatBps)<=0n)return invalid();
  return result;
}
export function buildDevelopmentPolicy(value:unknown={}) {
  const config=validateDevelopmentConfig(value);
  const version='KIE-DEV-'+createHash('sha256').update(JSON.stringify({config,catalog:KIE_COST_CATALOG,checked:KIE_COST_VERIFIED_DATE})).digest('hex').slice(0,20);
  return freeze({developmentOnly:true as const,version,config,sourceDate:KIE_COST_VERIFIED_DATE});
}
export type DevelopmentPolicy=ReturnType<typeof buildDevelopmentPolicy>;
function freeze<T>(value:T):T {
  if(value&&typeof value==='object') {for(const item of Object.values(value))freeze(item);Object.freeze(value);}
  return value;
}
export function loadDevelopmentPolicy(configDir:string) {
  let file:number|undefined;
  try {file=openSync(join(configDir,'pricing-policy.json'),constants.O_RDONLY|constants.O_NOFOLLOW);
    const stat=fstatSync(file);if(!stat.isFile()||stat.size>16384)return invalid();
    return buildDevelopmentPolicy(JSON.parse(readFileSync(file,'utf8')));
  }catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return buildDevelopmentPolicy();
    // Do not expose file contents or diagnostics at the configuration boundary.
    // eslint-disable-next-line preserve-caught-error -- An invalid policy must not log arbitrary local file data.
    throw Error('CREDIT_DEVELOPMENT_POLICY_INVALID');
  }finally{if(file!==undefined)closeSync(file);}
}
function floorPlan(config:DevelopmentPolicyConfig) {
  return config.plans.reduce((a,b)=>BigInt(a.grossPriceKrw)*BigInt(b.baseCredits+b.bonusCredits)
    <=BigInt(b.grossPriceKrw)*BigInt(a.baseCredits+a.bonusCredits)?a:b);
}
/** The cost of one request as a catalog states it: the row it came from (only its kind matters here) and the provider's price. */
export interface ProviderCost {row:{kind:string};amountMicros:number;billedDurationMs:number|null;
  /** Images the cost is for, when it is for more than one (the layer decomposition): each is stored, so storage is charged for each. */
  outputImages?:number}
export function developmentPrice(policy:DevelopmentPolicy,input:CatalogRequest) {
  return priceFromCost(policy,catalogCost(input));
}
/** Turns a provider's cost into the credits charged, whichever catalog the cost came from. */
export function priceFromCost<C extends ProviderCost>(policy:DevelopmentPolicy,cost:C) {
  const c=policy.config,plan=floorPlan(c),totalCredits=BigInt(plan.baseCredits+plan.bonusCredits);
  const denominator=totalCredits*BigInt(10000+c.vatBps)*10000n;
  const numerator=BigInt(plan.grossPriceKrw)*(10000n*BigInt(10000-c.targetDirectMarginBps)-BigInt(c.pgBps)*BigInt(10000+c.vatBps));
  const storage=(cost.row.kind==='image'?c.imageStorageKrw:c.videoStorageKrw)*(cost.outputImages??1);
  const directMicros=BigInt(cost.amountMicros)*BigInt(c.usdKrw)+BigInt(storage)*1000000n;
  const divisor=numerator*1000000n,charge=Number((directMicros*denominator+divisor-1n)/divisor);
  if(!Number.isSafeInteger(charge)||charge<=0)throw Error('CREDIT_PRICING_UNAVAILABLE');
  const netPerCredit=plan.grossPriceKrw*10000/((plan.baseCredits+plan.bonusCredits)*(10000+c.vatBps));
  const revenue=charge*netPerCredit,pg=charge*plan.grossPriceKrw/(plan.baseCredits+plan.bonusCredits)*c.pgBps/10000;
  const api=cost.amountMicros/1000000*c.usdKrw,contribution=revenue-pg-api-storage;
  return {policyVersion:policy.version,chargeCredits:charge,providerCost:{currency:'USD' as const,amountMicros:cost.amountMicros},
    floorPlanId:plan.id,netPerCredit,revenueKrw:revenue,pgKrw:pg,apiKrw:api,storageKrw:storage,
    directContributionKrw:contribution,directMargin:contribution/revenue,...cost};
}
