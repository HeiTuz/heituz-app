import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import { executionTestProcess } from './_executionTestProcess.ts';
import { openRouteHarness, type RouteCase } from './_executionRouteHarness.ts';
import { chromium, expect, type Page } from '../ui/node_modules/@playwright/test/index.mjs';
import { chromeLaunchOptions } from './_chromeLaunch.ts';
const output = 'output/create-workspace';
const COVER = '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="200"><rect width="160" height="200" fill="#896b53"/></svg>';
/** What the feed route answers: no feed, as in an app that has none, until the last step puts cards in it. */
let feed: unknown[] = [];
const feedCard = (n: number) => ({ id: `p${n}`, title: `Look ${n}`, family: 'portrait', prompt: `prompt ${n}`, aspect: '1:1', cover: '/feed-cover.svg',
  images: ['/feed-cover.svg'], date: '2026-11-04', slot: 'lunch', publishedAt: '2026-11-04T00:00:00Z', modelLabel: 'GPT Image', source: { kind: 'threads' } });
async function prepare(page: Page, f: RouteCase) {
  page.on('pageerror',error=>{console.error('Fixture page error:',error.message);});
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== f.baseURL) return route.abort();
    if (url.pathname === '/feed-cover.svg') return route.fulfill({contentType:'image/svg+xml',body:COVER});
    if (!url.pathname.startsWith('/api/') || ['/api/models','/api/generate','/api/events'].includes(url.pathname)
      || url.pathname.startsWith('/api/history') || url.pathname.startsWith('/api/sessions')) return route.continue();
    if (url.pathname === '/api/github/star') return route.fulfill({json:{prompted:true,state:null}});
    if (url.pathname === '/api/credit-plan') return route.fulfill({json:{state:'unavailable'}});
    if (url.pathname === '/api/about/notices') return route.fulfill({json:{ok:true,data:{available:false,sections:[]}}});
    // With no feed the styles area says there is nothing yet; it is not the failed-feed notice.
    if (url.pathname === '/api/presets/feed') return route.fulfill({json:{ok:true,status:feed.length>0?'ready':'none',presets:feed,families:[],total:feed.length,nextCursor:null}});
    return route.fulfill({ json: url.pathname === '/api/auth/lan/session'
      ? { mode: 'local', authenticated: true, expiresAt: null } : { ok: true } });
  });
  await page.addInitScript(() => {
    localStorage.setItem('imggen2.locale','ko'); localStorage.setItem('imggen2.theme','light');
    localStorage.setItem('imggen2.onboardingDismissed','1'); localStorage.setItem('imggen2.workSettingsSeen.v1','1');
    localStorage.setItem('imggen2.mpw.settings.v1', JSON.stringify({enabled:false,engine:'codex',models:{}}));
  });
  await page.goto(f.baseURL + '/#create');
  await expect(page.locator('.create-workspace')).toBeVisible();
  await emptyStyles(page);
}
/** No feed: the styles section stays, says so in a status line, and lists no card and no way to a list. */
async function emptyStyles(page: Page) {
  const section = page.locator('.create-workspace__stage .home-presets');
  await expect(section.locator('[role=status]')).toBeVisible();
  await expect(section).toHaveAttribute('aria-busy','false');
  await expect(section.locator('.home-preset')).toHaveCount(0);
  await expect(section.locator('.home-presets__more')).toHaveCount(0);
  await expect(section.locator('[role=alert]')).toHaveCount(0);
}
/** Before a first result the form folds everything but the model, the prompt, attach and generate behind "More" (flow brief 2.3, F12). */
async function openMore(page: Page) {
  const more = page.getByRole('button',{name:'더 보기',exact:true});
  if (await more.getAttribute('aria-expanded') !== 'true') await more.click();
  await expect(more).toHaveAttribute('aria-expanded','true');
}
/** P5b S7, layout 2.3: MPW is a card of its own, and the options most people never change are one fold (not the toolbar or the model menu). */
async function formLayout(page: Page) {
  await openMore(page);
  await expect(page.locator('section#form-mpw').getByRole('switch',{name:/다듬기/})).toBeVisible();
  const toolbar = page.locator('.composer__toolbar');
  await expect(toolbar.getByRole('button',{name:/Direct/})).toHaveCount(0);
  await expect(toolbar.locator('.web-search-toggle')).toHaveCount(0);
  const fold = page.locator('details.form-detail');
  await fold.locator('summary').click();
  for (const name of ['추론 강도','웹 검색','프롬프트 처리']) await expect(fold.getByText(name,{exact:true})).toBeVisible();
  await expect(fold.getByRole('switch',{name:/Direct/})).toBeVisible();
  await expect(fold.getByLabel('추론 강도',{exact:true})).toBeVisible();
  await expect(page.getByRole('listbox',{name:'생성 모델',exact:true,includeHidden:true}).getByRole('group',{name:'추론',includeHidden:true})).toHaveCount(0);
  await fold.locator('summary').click();
}
async function navigate(page: Page) {
  const nav = page.locator('.nav-rail');
  const prompt = page.getByRole('textbox',{name:/원하는 이미지를 설명/});
  await prompt.fill('Synthetic saved draft');
  await nav.getByRole('button',{name:'홈',exact:true}).click();
  await expect(page.locator('.home-workspace')).toBeVisible();
  // Home's start card brings the create screen back with the draft as it was left.
  await page.getByTestId('home-card-create').click();
  await expect(page.locator('.create-workspace')).toBeVisible();
  await expect(prompt).toHaveValue('Synthetic saved draft');
  // P5b S7: MPW is a real switch (role=switch, named by its label), not a button that spells ON/OFF.
  await openMore(page);
  const mpw = page.getByRole('switch',{name:/다듬기/});
  await expect(mpw).toBeVisible();
  await expect(mpw).not.toBeChecked();
  await formLayout(page);
  await nav.getByRole('button',{name:'워크플로',exact:true}).click();
  await expect(page.locator('.node-canvas')).toBeVisible();
  await nav.getByRole('button',{name:'만들기',exact:true}).click();
  await expect(prompt).toHaveValue('Synthetic saved draft');
}
async function generateAndReopen(page: Page, f: RouteCase, name: string) {
  // P5b S7: the model card is the one place the lane is chosen (the second, status-listing lane select is gone from the form). The lane and the model
  // select are the astryx Selector (B3a): their rows are options of a list that is not shown until it is opened, so they are counted as attached,
  // and a choice opens the list and clicks the row.
  const laneRows = page.getByRole('listbox',{name:'생성 프로바이더',exact:true,includeHidden:true}).first().getByRole('option',{includeHidden:true});
  await expect(page.getByRole('combobox',{name:'생성 프로바이더',exact:true})).toHaveCount(1);
  await expect(page.locator('select[aria-label="공급자"]')).toHaveCount(0);
  // KIE is a development lane: the product build served here does not list it, but a stored selection stays listed (and the
  // other development lanes stay out). So the lane is stored and the page reloaded, not picked from the list.
  await expect(laneRows.filter({hasText:/KIE/})).toHaveCount(0);
  await page.evaluate(()=>localStorage.setItem('imggen2.generationDefaults',JSON.stringify({provider:'kie'})));
  await page.reload();
  await expect(page.locator('#sidebar-generation-provider')).toContainText('KIE');
  await expect(laneRows.filter({hasText:/GPT API/})).toHaveCount(0);
  // The reload dropped the unsaved draft; the earlier steps already checked it survives navigation.
  await page.getByRole('textbox',{name:/원하는 이미지를 설명/}).fill('Synthetic saved draft');
  await page.locator('#sidebar-generation-model:visible').first().click();
  await page.getByRole('listbox',{name:'생성 모델',exact:true}).getByRole('option').filter({has:page.locator('[data-row-slot="name"]',{hasText:/^GPT Image 2\.5 Sunburst$/})}).click();
  // The size and background groups are native selects named by their titles; they sit in the folded part of a form with no result yet.
  await openMore(page);
  await page.getByLabel('해상도',{exact:true}).selectOption({label:'4K'});
  await page.locator('.kie-background-options').getByLabel('배경',{exact:true}).selectOption({label:'투명'});
  await page.screenshot({path:join(output,name+'-inputs.png')});
  const before = f.calls.filter(c=>c.method==='POST').length;
  await page.locator('.generate-btn').click();
  await expect.poll(()=>f.calls.filter(c=>c.method==='POST').length).toBe(before+1);
  await expect(page.locator('.create-workspace__stage img[src*="/generated/"]').first()).toBeVisible();
  await f.waitSettled();
  const call = f.calls.filter(c=>c.method==='POST').at(-1)!;
  const payload = JSON.parse(call.body);
  assert.equal(payload.model,'gpt-image-2-5-sunburst-text-to-image');
  assert.equal(payload.input.resolution,'4K'); assert.equal(payload.input.background,'transparent');
  assert.equal(Object.hasOwn(payload.input,'quality'),false);
  await page.locator('.create-workspace__views').getByRole('radio',{name:'프리셋'}).click(); // a segmented control (radiogroup), not a select
  await emptyStyles(page);
  // The library opens on its grid of saved results; the header's viewer switch brings up the viewer on the newest one, that result large over
  // the strip of saved ones. The create screen still shows it too.
  await page.locator('.nav-rail').getByRole('button',{name:'라이브러리',exact:true}).click();
  await expect(page.locator('.gallery__tile img').first()).toBeVisible();
  await page.getByRole('button',{name:'뷰어',exact:true}).click();
  await expect(page.locator('.library-viewer img[src*="/generated/"]')).toBeVisible();
  await expect(page.locator('.library-strip__thumb').first()).toBeVisible();
  const url = await page.locator('.library-viewer img[src*="/generated/"]').getAttribute('src');
  await page.locator('.nav-rail').getByRole('button',{name:'만들기',exact:true}).click();
  await expect(page.locator('.create-workspace__stage img[src*="/generated/"]').first()).toBeVisible();
  const file = new URL(url!,f.baseURL).pathname.split('/').at(-1)!;
  const meta = JSON.parse(await readFile(join(f.generatedDir,file+'.json'),'utf8'));
  assert.equal(meta.model,payload.model);
  await page.screenshot({path:join(output,name+'-result.png')});
  return {name,model:meta.model,prompt:meta.prompt,createCalls:1,libraryReopened:true};
}
/** P5b S7: on a short window the generate button stays on screen (the footer is outside the scrolling fields) and nothing overflows. */
async function shortWindows(page: Page) {
  for (const [width,height] of [[1000,720],[960,600]] as const) {
    await page.setViewportSize({width,height});
    await expect(page.locator('.create-workspace__inputs')).toBeVisible();
    const box = await page.locator('.generate-btn').boundingBox();
    assert.ok(box && box.y >= 0 && box.y + box.height <= height, `the generate button is on screen at ${width}x${height}: ${JSON.stringify(box)}`);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    const fields = await page.locator('.create-workspace__fields').evaluate((el)=>({scroll:el.scrollHeight,client:el.clientHeight}));
    assert.ok(fields.client > 120, `the fields keep room to be read at ${width}x${height}: ${JSON.stringify(fields)}`);
    await page.screenshot({path:join(output,`short-${width}x${height}.png`)});
  }
}
async function narrow(page: Page) {
  for (const width of [980,780,390]) {
    await page.setViewportSize({width,height:900});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    // The first result's toast carries a "view" button and stays for 15 seconds (it can be reached from the keyboard); on a phone it sits at the top: closing it is what a person does.
    for (const close of await page.getByRole('button',{name:'알림 닫기'}).all()) await close.click();
    const prompt = page.getByRole('textbox',{name:/원하는 이미지를 설명/});
    if (width > 800) {
      // A desktop width keeps the form as the column beside the result, generate footer included.
      await expect(page.locator('.create-workspace__inputs--column')).toBeVisible();
      await expect(page.locator('.create-workspace__submit')).toBeVisible();
      await expect(page.getByTestId('create-bar')).toHaveCount(0);
    } else {
      // A phone width shows the result alone: the form is the sheet the bar under it opens (flow brief S4).
      await expect(page.locator('#create-inputs')).toHaveCount(0);
      await page.screenshot({path:join(output,`narrow-${width}.png`)});
      await page.getByTestId('create-bar').getByRole('button',{name:'프롬프트 고치기',exact:true}).click();
      const sheet = page.getByRole('dialog',{name:'프롬프트 고치기',exact:true});
      await expect(sheet).toBeVisible();
      await expect(sheet.locator('.create-workspace__submit .generate-btn')).toBeVisible();
      await page.screenshot({path:join(output,`narrow-${width}-sheet.png`)});
      await expect(prompt).toHaveValue('Synthetic saved draft');
      await page.keyboard.press('Escape');
      await expect(sheet).toHaveCount(0);
    }
    await page.locator('.nav-rail').getByRole('button',{name:'설정',exact:true}).click();
    await page.getByRole('button',{name:'작업 기본 설정 열기',exact:true}).click();
    await expect(page.getByRole('dialog',{name:'작업 기본 설정',exact:true})).toBeVisible();
    await page.keyboard.press('Escape');
    await page.locator('.nav-rail').getByRole('button',{name:'만들기',exact:true}).click();
  }
}
/** The styles view with a feed: eight cover cards, and neither the window nor the stage scrolls sideways at any of the widths above. */
async function feedCards(page: Page) {
  feed = Array.from({length:8},(_,n)=>feedCard(n));
  await page.reload();
  await page.locator('.create-workspace__views').getByRole('radio',{name:'프리셋'}).click(); // a segmented control (radiogroup), not a select
  const stage = page.locator('.create-workspace__stage');
  // Home sets its section heading under a class this screen lacks; here it has to come out as a heading too (the screen's own title is the page header's h1).
  const weight = await page.locator('.create-workspace__stage .home-presets h2').evaluate(el=>getComputedStyle(el).fontWeight);
  assert.equal(weight,'600');
  for (const width of [1440,980,780,390]) {
    await page.setViewportSize({width,height:900});
    await expect(stage.locator('.home-preset--feed')).toHaveCount(8);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,`the window does not scroll sideways at ${width}px`);
    assert.equal(await stage.evaluate(el=>el.scrollWidth<=el.clientWidth),true,`the stage does not scroll sideways at ${width}px`);
    await page.screenshot({path:join(output,`feed-${width}.png`)});
  }
}
if (executionTestProcess(import.meta.url)) test('Chrome create flow preserves drafts, model options, stored results and narrow layout',async()=>{
  await mkdir(output,{recursive:true}); const browser=await chromium.launch(chromeLaunchOptions());
  const harness=await openRouteHarness();
  const png=await sharp({create:{width:64,height:64,channels:3,background:'#ddd'}}).png().toBuffer();
  const evidence:unknown[]=[];
  try { await harness.run('classic',{context:{kieApiKey:'fixture-only',kiePollDelayMs:0},configureApp:async(app,ctx)=>{
    (await import('../routes/models.ts')).registerModelsRoutes(app,ctx,{detectAgyInstalled:async()=>false,listComfyWorkflows:async()=>[]});
    (await import('../routes/events.ts')).registerEventsRoute(app,ctx);
    (await import('../routes/history.ts')).registerHistoryRoutes(app,ctx);
    (await import('../routes/sessions.ts')).registerSessionRoutes(app,ctx);
    app.use('/generated',express.static(ctx.config.storage.generatedDir)); app.use(express.static(resolve('ui/dist')));
  },upstream(call){
    if(call.url.endsWith('createTask')) return Response.json({code:200,data:{taskId:'create-ui-fake'}});
    if(call.url.includes('recordInfo')) return Response.json({code:200,data:{taskId:'create-ui-fake',state:'success',resultJson:JSON.stringify({resultUrls:['https://fixture.invalid/ui.png']})}});
    assert.equal(call.url,'https://fixture.invalid/ui.png'); return new Response(png,{headers:{'content-type':'image/png'}});
  }},async f=>{
    const page=await browser.newPage({viewport:{width:1440,height:1000}});page.setDefaultTimeout(5000);
    await prepare(page,f);await navigate(page);evidence.push(await generateAndReopen(page,f,'chrome'));await shortWindows(page);await narrow(page);await feedCards(page);await page.close();
  }); } catch(error) {console.error(error);throw error;} finally {
    const cleanup=await Promise.allSettled([harness.close(),browser.close()]);
    for(const result of cleanup)if(result.status==='rejected')throw result.reason;
  }
  await writeFile(join(output,'result.json'),JSON.stringify({ok:true,evidence,narrowWidths:[980,780,390],realProviderCalls:0,electron:'unverified: automation startup connection stalled'},null,2));
});
