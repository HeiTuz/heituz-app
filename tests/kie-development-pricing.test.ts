import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildDevelopmentPolicy, developmentPrice, DEFAULT_DEVELOPMENT_CONFIG, loadDevelopmentPolicy } from '../lib/credits/developmentPolicy.ts';
import { developmentFixturePricing } from '../lib/credits/developmentPricing.ts';
const baseline=buildDevelopmentPolicy();
test('Expert full use is the floor; all verified image combinations meet 40% with the smallest integer deduction',()=>{
  const expected={'gpt-image-2':[8,13,20],'nano-banana-2':[11,15,23],'nano-banana-pro':[23,23,30]};
  for(const [modelId,credits] of Object.entries(expected))for(const [i,resolution] of ['1K','2K','4K'].entries()) {
    const price=developmentPrice(baseline,{modelId,resolution});
    assert.equal(price.floorPlanId,'expert');assert.equal(price.netPerCredit,11.25);assert.equal(price.chargeCredits,credits[i]);
    assert.ok(price.directMargin>=0.4);assert.ok(price.directContributionKrw>0);
    const previousRevenue=(price.chargeCredits-1)*11.25,previousPg=(price.chargeCredits-1)*12.375*0.033;
    assert.ok((previousRevenue-previousPg-price.apiKrw-price.storageKrw)/previousRevenue<0.4);
  }
});
test('video rates bill output only or total input plus output; video storage is charged once',()=>{
  const normal=developmentPrice(baseline,{modelId:'seedance-2-5',resolution:'720p',outputDurationMs:5000});
  assert.equal(normal.providerCost.amountMicros,1575000);assert.equal(normal.storageKrw,20);assert.equal(normal.chargeCredits,376);
  const input=developmentPrice(baseline,{modelId:'seedance-2-5',resolution:'720p',hasInputVideo:true,inputVideoDurationMs:2000,outputDurationMs:5000});
  assert.equal(input.billedDurationMs,7000);assert.equal(input.providerCost.amountMicros,1330000);assert.equal(input.chargeCredits,318);
  for(const resolution of ['480p','720p','1080p']) {
    assert.ok(developmentPrice(baseline,{modelId:'seedance-2-5',resolution,outputDurationMs:10000}).directMargin>=0.4);
  }
});
test('unknown options/Draft never become free or executable; cost catalog does not expand adapters',()=>{
  for(const input of [{modelId:'seedance-2-5',resolution:'480p',mode:'draft',outputDurationMs:5000},
    {modelId:'seedance-2-5',resolution:'720p'}, {modelId:'seedance-2-5',resolution:'720p',hasInputVideo:true,outputDurationMs:5000},
    {modelId:'gpt-image-2',resolution:'8K'}, {modelId:'gpt-image-2',resolution:'1K',modifiers:['unverified-option']}]) {
    assert.throws(()=>developmentPrice(baseline,input as Parameters<typeof developmentPrice>[1]),/PRICING_UNAVAILABLE/);
  }
  const pricing=developmentFixturePricing(baseline);
  assert.throws(()=>pricing.resolve!({modelId:'nano-banana-2',prompt:'x',options:{aspectRatio:'1:1',resolution:'1K'}}),/PRICING_UNAVAILABLE/);
  assert.throws(()=>pricing.resolve!({modelId:'gpt-image-2',prompt:'x',options:{aspectRatio:'1:1',resolution:'1K',background:'transparent'}}),/PRICING_UNAVAILABLE/);
});
test('every assumption is adjustable; bonuses reduce unit revenue and cause a new immutable policy version',()=>{
  for(const change of [{targetDirectMarginBps:5000},{usdKrw:2000},{vatBps:1200},{pgBps:400},{imageStorageKrw:10},{videoStorageKrw:30}]) {
    assert.notEqual(buildDevelopmentPolicy(change).version,baseline.version);
  }
  const plans=structuredClone(DEFAULT_DEVELOPMENT_CONFIG.plans);plans.find(p=>p.id==='expert')!.bonusCredits=2000;
  const bonus=buildDevelopmentPolicy({plans}),price=developmentPrice(bonus,{modelId:'gpt-image-2',resolution:'1K'});
  assert.equal(price.netPerCredit,9);assert.equal(price.chargeCredits,10);assert.ok(price.directMargin>=.4);
  assert.notEqual(bonus.version,baseline.version);
  assert.throws(()=>{baseline.config.usdKrw=1;},TypeError);
  assert.throws(()=>buildDevelopmentPolicy({usdKrw:0}),/POLICY_INVALID/);
  assert.throws(()=>buildDevelopmentPolicy({targetDirectMarginBps:9999}),/POLICY_INVALID/);
  assert.throws(()=>buildDevelopmentPolicy({plans:[]}),/POLICY_INVALID/);
  assert.throws(()=>buildDevelopmentPolicy({unknownCost:0}),/POLICY_INVALID/);
});
test('only the fixed non-secret local pricing file is read; missing uses defaults and malformed/symlink fail closed',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'imggen2-dev-pricing-'));
  try {assert.equal(loadDevelopmentPolicy(dir).version,baseline.version);
    const file=join(dir,'pricing-policy.json');await writeFile(file,JSON.stringify({usdKrw:2000}));
    assert.equal(loadDevelopmentPolicy(dir).config.usdKrw,2000);
    await writeFile(file,'invalid');assert.throws(()=>loadDevelopmentPolicy(dir),/POLICY_INVALID/);
    await rm(file);await writeFile(join(dir,'target.json'),'{}');await symlink(join(dir,'target.json'),file);
    assert.throws(()=>loadDevelopmentPolicy(dir),/POLICY_INVALID/);
  }finally{await rm(dir,{recursive:true,force:true});}
});
