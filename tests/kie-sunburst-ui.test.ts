import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {mkdir,readFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import sharp from 'sharp';
import {executionTestProcess} from './_executionTestProcess.ts';
import {openRouteHarness,type RouteCase} from './_executionRouteHarness.ts';
import {KIE_SUNBURST_MODEL} from '../lib/kie/schema.ts';
import {chromium,expect,type Page} from '../ui/node_modules/@playwright/test/index.mjs';
import { chromeLaunchOptions } from './_chromeLaunch.ts';
async function checkWindow(page:Page,f:RouteCase) {
 await page.route('**/*',route=>{
  const url=new URL(route.request().url());if(url.origin!==f.baseURL)return route.abort();
  if(!url.pathname.startsWith('/api/')||['/api/models','/api/generate','/api/events','/api/history'].includes(url.pathname)||url.pathname.startsWith('/api/sessions'))return route.continue();
  return route.fulfill({json:url.pathname==='/api/auth/lan/session'?{mode:'local',authenticated:true,expiresAt:null}:{ok:true}});
 });
 await page.addInitScript(()=>{localStorage.setItem('imggen2.locale','ko');localStorage.setItem('imggen2.onboardingDismissed','1');localStorage.setItem('imggen2.workSettingsSeen.v1','1');
  // KIE is a development lane: the product build served here does not list it, but a stored selection stays listed. So the lane is
  // stored (once, so a later reload keeps what the page saved), not picked from the list.
  if(!localStorage.getItem('imggen2.generationDefaults'))localStorage.setItem('imggen2.generationDefaults',JSON.stringify({provider:'kie'}));});
 await page.goto(f.baseURL+'/#create');
 await expect(page.locator('.gen-provider-model__select--provider').first()).toContainText('KIE');
 // The model list is the astryx Selector: its rows are options of a list that is not shown until it is opened (counted as attached), and a choice opens the list and clicks the row.
 const rows=page.getByRole('listbox',{name:'생성 모델',exact:true,includeHidden:true}).first().getByRole('option',{includeHidden:true});
 await expect(rows).toHaveCount(2);
 const model=page.locator('#sidebar-generation-model:visible').first();
 await model.click();
 await page.getByRole('listbox',{name:'생성 모델',exact:true}).getByRole('option').filter({has:page.locator('[data-row-slot="name"]',{hasText:/^GPT Image 2\.5 Sunburst$/})}).click();
 await expect(model.locator('.model-trigger__label')).toHaveText('GPT Image 2.5 Sunburst');
 await page.getByRole('textbox',{name:/원하는 이미지를 설명/}).fill('An isolated synthetic white square without backdrop scenery or shadow');
 // Aspect ratio, resolution and background are native selects (shared Select), chosen with selectOption; before a first result they are folded under "More".
 await page.getByRole('button',{name:'더 보기',exact:true}).click();
 await page.getByRole('combobox',{name:'해상도'}).selectOption('4K');
 const background=page.locator('.kie-background-options');await expect(background).toBeVisible();
 // Before a first result the footer keeps only the cost line (the model is the select above, which was checked): the summary lines come with the first result.
 await expect(page.locator('.generation-summary__model')).toHaveCount(0);
 await expect(background.locator('.section-title')).toHaveText('배경');
 await background.getByRole('combobox',{name:'배경'}).selectOption('transparent');
 await expect(background).toContainText('독립된 피사체');
 await page.screenshot({path:'output/kie-sunburst/options.png'});
 await page.locator('.generate-btn').click();await expect.poll(()=>f.calls.filter(c=>c.method==='POST').length).toBe(1);
 await expect(page.locator('img[src*="/generated/"]').first()).toBeVisible();await f.waitSettled();
 const payload=JSON.parse(f.calls.find(c=>c.method==='POST')!.body);
 assert.equal(payload.model,KIE_SUNBURST_MODEL);assert.equal(payload.input.resolution,'4K');assert.equal(payload.input.background,'transparent');
 assert.equal(Object.hasOwn(payload.input,'quality'),false);
 const url=await page.locator('img[src*="/generated/"]').first().getAttribute('src');const filename=new URL(url!,f.baseURL).pathname.split('/').at(-1)!;
 const meta=JSON.parse(await readFile(join(f.generatedDir,filename+'.json'),'utf8'));assert.equal(meta.model,KIE_SUNBURST_MODEL);
 await page.screenshot({path:'output/kie-sunburst/result.png'});
}
if(executionTestProcess(import.meta.url))test('Chrome selects distinct Sunburst, verified 4K background, and stores mock model metadata',async()=>{
 await mkdir('output/kie-sunburst',{recursive:true});const browser=await chromium.launch(chromeLaunchOptions());
 const page=await browser.newPage({viewport:{width:1440,height:1000}});page.setDefaultTimeout(5000);
 const harness=await openRouteHarness(),png=await sharp({create:{width:8,height:8,channels:3,background:'#eee'}}).png().toBuffer();
 try {await harness.run('classic',{context:{kieApiKey:'fixture-only-sunburst',kiePollDelayMs:0},configureApp:async(app,ctx)=>{
  (await import('../routes/models.ts')).registerModelsRoutes(app,ctx,{detectAgyInstalled:async()=>false,listComfyWorkflows:async()=>[]});
  (await import('../routes/events.ts')).registerEventsRoute(app,ctx);(await import('../routes/history.ts')).registerHistoryRoutes(app,ctx);
  (await import('../routes/sessions.ts')).registerSessionRoutes(app,ctx);app.use('/generated',express.static(ctx.config.storage.generatedDir));app.use(express.static(resolve('ui/dist')));
 },upstream(call){
  if(call.url.endsWith('createTask'))return Response.json({code:200,data:{taskId:'sunburst-chrome-mock'}});
  if(call.url.includes('recordInfo'))return Response.json({code:200,data:{taskId:'sunburst-chrome-mock',state:'success',resultJson:JSON.stringify({resultUrls:['https://fixture.invalid/ui.png']})}});
  assert.equal(call.url,'https://fixture.invalid/ui.png');return new Response(png,{headers:{'content-type':'image/png'}});
 }},f=>checkWindow(page,f));}finally{await page.close();await harness.close();await browser.close();}
});
