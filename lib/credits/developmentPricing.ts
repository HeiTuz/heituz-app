import { developmentPrice, type DevelopmentPolicy } from './developmentPolicy.js';
import { KIE_COST_CATALOG } from './kieCostCatalog.js';
import type { CreditInput, FixturePricing } from './types.js';
export function developmentFixturePricing(policy:DevelopmentPolicy):FixturePricing {
  const frozen=structuredClone(policy);
  return {fixtureOnly:true,version:frozen.version,rates:{},resolve(input:CreditInput) {
    if(!['1:1','16:9'].includes(input.options.aspectRatio)||input.options.background!==undefined)throw Error('CREDIT_PRICING_UNAVAILABLE');
    const price=developmentPrice(frozen,{modelId:input.modelId,resolution:input.options.resolution});
    if(!price.row.executable)throw Error('CREDIT_PRICING_UNAVAILABLE');
    return {chargeCredits:price.chargeCredits,mapping:{providerId:'kie',providerModelId:price.row.providerModelId,
      mappingVersion:'kie-dev-supported-gpt-v1',providerCost:price.providerCost},snapshot:structuredClone(frozen)};
  }};
}
export const DEVELOPMENT_MODELS=KIE_COST_CATALOG.filter(row=>row.executable).map(row=>({id:row.id,label:row.label}));
