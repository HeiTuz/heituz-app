import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import { executionTestProcess } from './_executionTestProcess.ts';
import { openRouteHarness } from './_executionRouteHarness.ts';
import { chromium, expect } from '../ui/node_modules/@playwright/test/index.mjs';
import { chromeLaunchOptions } from './_chromeLaunch.ts';

if (executionTestProcess(import.meta.url)) test('Chrome selects KIE + 2K and normal async app route stores mock pixels', async () => {
  const browser = await chromium.launch(chromeLaunchOptions());
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => console.log('Fixture UI error:', error.message));
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'green' } }).png().toBuffer();
  const harness = await openRouteHarness();
  try {
    await harness.run('classic', { context: { kieApiKey: 'fixture-key', kiePollDelayMs: 0 },
      configureApp: async (app, ctx) => {
        (await import('../routes/models.ts')).registerModelsRoutes(app, ctx, { detectAgyInstalled: async () => false, listComfyWorkflows: async () => [] });
        (await import('../routes/events.ts')).registerEventsRoute(app, ctx);
        (await import('../routes/history.ts')).registerHistoryRoutes(app, ctx);
        (await import('../routes/sessions.ts')).registerSessionRoutes(app, ctx);
        app.use('/generated', express.static(ctx.config.storage.generatedDir));
        app.use(express.static(resolve('ui/dist')));
      }, upstream(call) {
        if (call.url.endsWith('/createTask')) return new Response(JSON.stringify({ code: 200, data: { taskId: 'ui-task' } }));
        if (call.url.includes('/recordInfo?taskId=ui-task')) return new Response(JSON.stringify({ code: 200, data: {
          taskId: 'ui-task', state: 'success', resultJson: JSON.stringify({ resultUrls: ['https://fixture.invalid/ui.png'] }) } }));
        assert.equal(call.url, 'https://fixture.invalid/ui.png');
        return new Response(png, { headers: { 'content-type': 'image/png' } });
      } }, async f => {
        await page.route('**/*', route => {
          const url = new URL(route.request().url());
          if (url.origin !== f.baseURL) return route.abort();
          if (!url.pathname.startsWith('/api/') || ['/api/models','/api/generate','/api/events','/api/history'].includes(url.pathname) || url.pathname.startsWith('/api/sessions')) return route.continue();
          // Only unrelated startup reads are stubs; generation, models, events,
          // history and result bytes all pass through the real app routes.
          const payload = url.pathname === '/api/auth/lan/session' ? { mode: 'local', authenticated: true, expiresAt: null }
            : url.pathname === '/api/oauth/status' ? { status: 'disabled' }
            : url.pathname === '/api/mpw/status' ? { installed: false, available: false }
            : url.pathname.includes('/sessions') ? { sessions: [] }
            : { ok: true };
          return route.fulfill({ json: payload });
        });
        await page.addInitScript(() => {
          localStorage.setItem('imggen2.locale', 'ko'); localStorage.setItem('imggen2.onboardingDismissed', '1');
          localStorage.setItem('imggen2.workSettingsSeen.v1', '1');
          // KIE is a development lane: the product build served here does not list it, but a stored selection stays listed. So
          // the lane is stored (once, so a later reload keeps what the page saved), not picked from the list.
          if (!localStorage.getItem('imggen2.generationDefaults')) localStorage.setItem('imggen2.generationDefaults', JSON.stringify({ provider: 'kie' }));
        });
        await page.goto(f.baseURL + '/#create');
        await mkdir('output/kie', { recursive: true });
        await page.screenshot({ path: 'output/kie/ui-start.png' });
        await expect(page.locator('.gen-provider-model__select--provider').first()).toContainText('KIE');
        await expect(page.locator('.gen-provider-model__select--model').first()).toContainText('GPT Image 2');
        // The model list is the astryx Selector: its rows are options of a list that is not shown until it is opened, so they are counted as attached.
        const rows = page.getByRole('listbox', { name: '생성 모델', exact: true, includeHidden: true }).first().getByRole('option', { includeHidden: true });
        await expect(rows).toHaveCount(2);
        await expect(rows.filter({ has: page.locator('[data-row-slot="name"]', { hasText: /^GPT Image 2$/ }) })).toHaveCount(1);
        await expect(rows.filter({ has: page.locator('[data-row-slot="name"]', { hasText: /^GPT Image 2\.5 Sunburst$/ }) })).toHaveCount(1);
        await page.getByRole('textbox', { name: /원하는 이미지를 설명/ }).fill('Chrome KIE synthetic green square');
        await mkdir('output/kie', { recursive: true });
        await page.screenshot({ path: 'output/kie/ui-before.png' });
        // The regular controls panel uses the KIE-only resolution selector (a native select); before a first result it is folded under "More".
        await page.getByRole('button', { name: '더 보기', exact: true }).click();
        const resolution = page.getByRole('combobox', { name: '해상도' });
        await resolution.selectOption('2K');
        await page.locator('.generate-btn').click();
        await expect.poll(() => f.calls.filter(c => c.method === 'POST').length).toBe(1);
        await expect(page.locator('img[src*="/generated/"]').first()).toBeVisible();
        await f.waitSettled();
        const payload = JSON.parse(f.calls[0].body);
        assert.equal(payload.input.resolution, '2K'); assert.ok(payload.input.prompt.includes('Chrome KIE synthetic'));
        const imageUrl = await page.locator('img[src*="/generated/"]').first().getAttribute('src');
        assert.ok(imageUrl);
        const filename = decodeURIComponent(new URL(imageUrl, f.baseURL).pathname.split('/').at(-1)!);
        assert.equal((await sharp(await readFile(join(f.generatedDir, filename))).metadata()).width, 8);
        await page.keyboard.press('Escape');
        await page.screenshot({ path: 'output/kie/ui-result.png' });
        const firstBytes = await readFile(join(f.generatedDir, filename));
        await resolution.selectOption('4K');
        await page.locator('.generate-btn').click();
        await expect.poll(() => f.calls.filter(c => c.method === 'POST').length).toBe(2);
        await expect.poll(async () => page.locator('img[src*="/generated/"]').first().getAttribute('src')).not.toBe(imageUrl);
        assert.equal(JSON.parse(f.calls.filter(c => c.method === 'POST').at(-1)!.body).input.resolution, '4K');
        assert.deepEqual(await readFile(join(f.generatedDir, filename)), firstBytes);
        f.ctx.kieApiKey = undefined;
        await page.reload();
        // Without the server key the lane stays listed (it is the stored selection) and is marked as lacking its key.
        // The row names the lane, and its state line says the key is missing.
        await expect(page.locator('.gen-provider-model__select--provider').first()).toContainText('KIE (개발)');
        await expect(page.locator('.gen-provider-model__select--provider').first()).toContainText('키 없음');
        await page.getByRole('textbox', { name: /원하는 이미지를 설명/ }).fill('Missing key draft retained');
        const blocked = page.waitForResponse(response => new URL(response.url()).pathname === '/api/generate');
        await page.locator('.generate-btn').click();
        assert.equal((await blocked).status(), 401);
        await expect(page.getByRole('textbox', { name: /원하는 이미지를 설명/ })).toHaveValue('Missing key draft retained');
        assert.equal(f.calls.filter(c => c.method === 'POST').length, 2);
        assert.deepEqual(await readFile(join(f.generatedDir, filename)), firstBytes);
        await page.screenshot({ path: 'output/kie/ui-key-missing.png' });
      });
  } finally { await page.close(); await harness.close(); await browser.close(); }
});
