import { test, expect, type Locator, type Page } from '@playwright/test';
import { readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { E2E_ORIGIN } from "./_origin";
import { expectRowSelected, laneRow, laneTrigger } from "./fixtures/modelPicker";

const fixturePaths: string[] = [];
test.afterEach(async () => { for (const path of fixturePaths.splice(0)) await rm(path, { force: true }); });
/** The row keeps vary, edit and save; the rest (copy, area edit, ...) is in the "more" menu, which closes after a choice. */
async function chooseFromMore(actions: Locator, name: string) {
  await actions.getByRole('button', { name: '더보기', exact: true }).click();
  await actions.page().getByRole('menuitem', { name, exact: true }).click();
}
/** "Start from this result" over a draft asks before it replaces the prompt and the references; this answers yes. */
async function continueOverDraft(page: Page) {
  await page.locator('.composer__toolbar').getByRole('button', { name: '변형', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '이 결과로 새로 시작' });
  await expect(dialog).toContainText('작성 중인 프롬프트와 레퍼런스가 이 결과의 것으로 바뀝니다.');
  await dialog.getByRole('button', { name: '바꾸기', exact: true }).click();
}
async function writeOriginal(page: Page, original: Buffer): Promise<string> {
  const health = await (await page.request.get('/api/health')).json();
  expect(health.offlinePreview).toBe(true);
  expect(health.root).toMatch(/^\/(?:private\/)?tmp\/imggen2-electron-restart-[^/]+\/app$/);
  expect(await readFile(join(health.root, '.restart-fixture-owned'), 'utf8')).toBe('temporary-offline-test\n');
  const filename = `media-${crypto.randomUUID()}.jpeg`;
  const originalPath = join(health.root, '.offline-preview-data/generated', filename);
  await writeFile(originalPath, original, { flag: 'wx' });
  fixturePaths.push(originalPath);
  return filename;
}

test('saved JPEG downloads unchanged and copies/attaches full size without generation or OS clipboard writes', async ({ page }) => {
  const original = await sharp({ create: { width: 640, height: 480, channels: 3, background: '#2168b0' } }).jpeg().toBuffer();
  const filename = await writeOriginal(page, original);
  await page.route('**/*', route => new URL(route.request().url()).origin === E2E_ORIGIN ? route.continue() : route.abort());
  await page.addInitScript(() => {
    localStorage.setItem('imggen2.locale', 'ko'); localStorage.setItem('imggen2.onboardingDismissed', '1');
    localStorage.setItem('imggen2.workSettingsSeen.v1', '1');
    (window as any).__copiedImages = [];
    (window as any).ClipboardItem = class { constructor(public value: Record<string, Blob>) {} };
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write: async (items: Array<{ value: Record<string, Blob> }>) => {
      const blob = items[0].value['image/png']; const image = await createImageBitmap(blob);
      (window as any).__copiedImages.push({ type: blob.type, width: image.width, height: image.height }); image.close();
    } } });
  });
  await page.route('**/api/history?*', route => route.fulfill({ json: { items: [{ filename,
    url: `/generated/${filename}`, prompt: 'Final saved prompt', userPrompt: 'Editable input', provider: 'api', createdAt: 1 }] } }));
  const generations: string[] = [];
  await page.route('**/api/**', route => {
    const request = route.request();
    if (request.method() === 'POST' && /\/(generate|edit|mpw\/prepare)(?:$|[/?])/.test(request.url())) {
      generations.push(request.url()); return route.fulfill({ status: 400, json: { error: 'Unexpected generation' } });
    }
    return route.fallback();
  });
  expect((await (await page.request.get('/api/health')).json()).offlinePreview).toBe(true);
  await page.goto('/#home');
  await page.locator('.home-recent-card__open').first().click();
  const actions = page.locator('.result-actions').first();
  const downloadEvent = page.waitForEvent('download');
  await actions.getByRole('button', { name: '기기에 저장', exact: true }).click();
  const download = await downloadEvent;
  expect(download.suggestedFilename()).toBe(filename);
  expect(await readFile((await download.path())!)).toEqual(original);
  await chooseFromMore(actions, '복사');
  await expect.poll(() => page.evaluate(() => (window as any).__copiedImages)).toEqual([{ type: 'image/png', width: 640, height: 480 }]);
  await page.locator('.composer__toolbar').getByRole('button', { name: '변형', exact: true }).click();
  const attached = page.locator('.composer__tray-thumbnail img').first();
  await expect(attached).toBeVisible();
  await expect.poll(() => attached.evaluate(image => ({ width: (image as HTMLImageElement).naturalWidth, height: (image as HTMLImageElement).naturalHeight })))
    .toEqual({ width: 640, height: 480 });
  expect(generations).toEqual([]);
});

async function openContinuationFixture(page: Page) {
  const original = await sharp({ create: { width: 640, height: 480, channels: 3, background: '#2168b0' } }).jpeg().toBuffer();
  const filename = await writeOriginal(page, original);
  await page.route('**/*', route => new URL(route.request().url()).origin === E2E_ORIGIN ? route.continue() : route.abort());
  await page.addInitScript(() => {
    localStorage.setItem('imggen2.locale', 'ko'); localStorage.setItem('imggen2.onboardingDismissed', '1');
    localStorage.setItem('imggen2.workSettingsSeen.v1', '1');
  });
  await page.route('**/api/history?*', route => route.fulfill({ json: { items: [{ filename,
    url: `/generated/${filename}`, prompt: 'Final saved prompt', userPrompt: 'Editable input', provider: 'api', createdAt: 1 }] } }));
  const generations: string[] = [];
  await page.route('**/api/**', route => {
    const request = route.request();
    if (request.method() === 'POST' && /\/(generate|edit|mpw\/prepare)(?:$|[/?])/.test(request.url())) {
      generations.push(request.url()); return route.fulfill({ status: 400, json: { error: 'Unexpected generation' } });
    }
    return route.fallback();
  });
  await page.goto('/#home');
  await page.locator('.home-recent-card__open').first().click();
  const actions = page.locator('.result-actions').first();
  await page.locator('.composer__toolbar').getByRole('button', { name: '변형', exact: true }).click();
  const attached = page.locator('.composer__tray-thumbnail img').first();
  await expect(attached).toBeVisible();
  return { original, filename, actions, attached, generations };
}

test('continuation failure keeps the draft and reference with a failure notice', async ({ page }) => {
  const { filename, attached, generations } = await openContinuationFixture(page);
  const composer = page.getByRole('textbox', { name: /첨부한 이미지로 무엇을 만들지/ });
  await composer.fill('Keep my unfinished draft');
  const previousReference = await attached.getAttribute('src');
  await page.route(`**/generated/${filename}`, route => route.fulfill({ status: 404, body: 'missing' }));
  await continueOverDraft(page);
  await expect(page.locator(".toast__message").filter({ hasText: "결과를 이어서 열지 못했습니다. 현재 입력과 참조를 유지했습니다." })).toBeVisible();
  await expect(composer).toHaveValue('Keep my unfinished draft');
  await expect(attached).toHaveAttribute('src', previousReference!);
  expect(generations).toEqual([]);
});

test('continuation loading preserves text typed while the source is pending', async ({ page }) => {
  const { filename, original, attached, generations } = await openContinuationFixture(page);
  const composer = page.getByRole('textbox', { name: /첨부한 이미지로 무엇을 만들지/ });
  await composer.fill('Draft before loading');
  const previousReference = await attached.getAttribute('src');
  let release: (() => void) | undefined;
  await page.route(`**/generated/${filename}`, async route => {
    await new Promise<void>(resolve => { release = resolve; });
    await route.fulfill({ contentType: 'image/jpeg', body: original });
  });
  await continueOverDraft(page);
  await expect.poll(() => !!release).toBe(true);
  await composer.fill('New text while loading');
  release!();
  await expect(page.locator(".toast__message").filter({ hasText: "결과를 이어서 열지 못했습니다. 현재 입력과 참조를 유지했습니다." })).toBeVisible();
  await expect(composer).toHaveValue('New text while loading');
  await expect(attached).toHaveAttribute('src', previousReference!);
  expect(generations).toEqual([]);
});

test('library continuation opens the chosen original in the composer without generation', async ({ page }) => {
  const { filename, generations } = await openContinuationFixture(page);
  await page.locator('.nav-rail').getByRole('button', { name: '워크플로', exact: true }).click();
  await page.locator('.nav-rail').getByRole('button', { name: '라이브러리', exact: true }).click();
  // The library opens on its grid, where the "start over from this result" button this test presses sits on the tiles.
  const tile = page.locator('.gallery__tile-wrap').filter({ has: page.locator(`img[src*="${filename}"]`) }).first();
  await tile.hover();
  await tile.getByRole('button', { name: '변형', exact: true }).click();
  // The composer holds the earlier continuation, so starting over from this result asks before it replaces that draft.
  const replace = page.getByRole('dialog', { name: '이 결과로 새로 시작' });
  await expect(replace).toContainText('작성 중인 프롬프트와 레퍼런스가 이 결과의 것으로 바뀝니다.');
  await replace.getByRole('button', { name: '바꾸기', exact: true }).click();
  await expect(page.locator('.library')).toHaveCount(0);
  await expect(page.locator('.app')).toHaveAttribute('data-ui-mode', 'classic');
  await expect(page.getByRole('textbox', { name: /첨부한 이미지로 무엇을 만들지/ })).toHaveValue('Final saved prompt');
  await expect(page.locator('.canvas img').first()).toHaveAttribute('src', new RegExp(filename.replace('.', '\\.')));
  expect(generations).toEqual([]);
});

test('a delayed canvas save cannot cancel saving a newer stroke', async ({ page }) => {
  const { filename, generations } = await openContinuationFixture(page);
  const writes: Array<{ annotations: { paths: unknown[] } }> = [];
  let release: (() => void) | undefined;
  await page.route(`**/api/annotations/${filename}`, async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { annotations: null } });
    writes.push(route.request().postDataJSON());
    if (writes.length === 1) await new Promise<void>(resolve => { release = resolve; });
    await route.fulfill({ json: { ok: true } });
  });
  await openDrawingCanvas(page);
  const frame = page.locator('.canvas-annotation-frame').first();
  await expect(frame).toBeVisible();
  const bounds = (await frame.boundingBox())!;
  async function stroke(offset: number) {
    await page.mouse.move(bounds.x + 80, bounds.y + offset);
    await page.mouse.down();
    await page.mouse.move(bounds.x + 160, bounds.y + offset + 30, { steps: 4 });
    await page.mouse.up();
  }
  await stroke(80);
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0].annotations.paths).toHaveLength(1);
  await stroke(140);
  release!();
  await expect.poll(() => writes.length).toBe(2);
  expect(writes[1].annotations.paths).toHaveLength(2);
  expect(generations).toEqual([]);
});

test('folder failure and explicit retry preserve the draft and refresh the configured path', async ({ page }) => {
  // Opening the folder is the desktop shell's: a browser only copies the path (U6e), so these runs stand in a shell bridge.
  await page.addInitScript(() => { (window as Window & { imggen2Desktop?: object }).imggen2Desktop = {}; });
  const { generations, attached } = await openContinuationFixture(page);
  const composer = page.getByRole('textbox', { name: /첨부한 이미지로 무엇을 만들지/ });
  await composer.fill('Keep this draft during folder retry');
  const reference = await attached.getAttribute('src');
  let restored = false, opens = 0;
  const label = '/tmp/explicit-selected-generated';
  await page.route('**/api/storage/status', route => route.fulfill({ json: { ok: true, data: {
    generatedDirLabel: label, targetExists: restored, generatedCount: restored ? 1 : 0,
    state: 'ok',
    doctorCommand: 'heituz doctor',
    overrides: { generatedDir: true, configDir: false },
  } } }));
  await page.route('**/api/storage/open-generated-dir', route => {
    opens++;
    return route.fulfill({ status: restored ? 200 : 500, json: restored ? { ok: true }
      : { ok: false, error: { code: 'DIRECTORY_NOT_FOUND', message: 'Missing selected folder' } } });
  });
  await page.getByRole('button', { name: '라이브러리 열기', exact: true }).click();
  const bar = page.locator('.gallery__storage-bar');
  await expect(bar).toContainText(label);
  const missing = '설정된 이미지 폴더가 없습니다. 저장 경로를 확인하고 폴더를 복원한 뒤 다시 열어 주세요.';
  await expect(bar).toContainText(missing);
  await bar.getByRole('button', { name: '폴더 열기', exact: true }).click();
  await expect(page.locator('.toast').filter({ hasText: missing })).toBeVisible();
  await page.screenshot({ path: 'output/storage-failure/folder-missing.png' });
  expect(opens).toBe(1);
  restored = true;
  await bar.getByRole('button', { name: '폴더 열기', exact: true }).click();
  await expect(page.locator('.toast').filter({ hasText: '생성 이미지 폴더를 열었습니다.' })).toBeVisible();
  await expect(bar).not.toContainText(missing);
  await expect(bar).toContainText(label);
  expect(opens).toBe(2);
  await page.locator('.nav-rail').getByRole('button', { name: '만들기', exact: true }).click();
  await expect(composer).toHaveValue('Keep this draft during folder retry');
  await expect(attached).toHaveAttribute('src', reference!);
  expect(generations).toEqual([]);
});

test('unknown folder status does not invent a default path or report a false open success', async ({ page }) => {
  // Opening the folder is the desktop shell's: a browser only copies the path (U6e), so these runs stand in a shell bridge.
  await page.addInitScript(() => { (window as Window & { imggen2Desktop?: object }).imggen2Desktop = {}; });
  const { generations } = await openContinuationFixture(page);
  await page.route('**/api/storage/status', route => route.fulfill({ status: 500, json: { error: 'Unavailable' } }));
  await page.route('**/api/storage/open-generated-dir', route => route.fulfill({ json: { ok: false } }));
  await page.getByRole('button', { name: '라이브러리 열기', exact: true }).click();
  const bar = page.locator('.gallery__storage-bar');
  await expect(bar).toContainText('확인 중 또는 확인 불가');
  await expect(bar).not.toContainText('~/.heituz/generated');
  await bar.getByRole('button', { name: '폴더 열기', exact: true }).click();
  await expect(page.locator('.toast').filter({ hasText: '이미지 폴더를 열지 못했습니다.' })).toBeVisible();
  await expect(page.locator('.toast').filter({ hasText: '생성 이미지 폴더를 열었습니다.' })).toHaveCount(0);
  await page.screenshot({ path: 'output/storage-failure/folder-unknown.png' });
  expect(generations).toEqual([]);
});

test('in a browser the folder button copies the path instead of opening a folder on the server computer', async ({ page }) => {
  await openContinuationFixture(page);
  let opens = 0;
  const label = '/tmp/explicit-selected-generated';
  await page.route('**/api/storage/status', route => route.fulfill({ json: { ok: true, data: {
    generatedDirLabel: label, targetExists: true, generatedCount: 1, state: 'ok', doctorCommand: 'heituz doctor',
    overrides: { generatedDir: true, configDir: false },
  } } }));
  await page.route('**/api/storage/open-generated-dir', route => { opens++; return route.fulfill({ json: { ok: true } }); });
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.getByRole('button', { name: '라이브러리 열기', exact: true }).click();
  const bar = page.locator('.gallery__storage-bar');
  // The server's absolute path is not the user's own: the bar names the folder, and the whole path is its tooltip.
  await expect(bar.locator('.gallery__storage-copy')).toHaveText('생성 이미지 폴더: explicit-selected-generated');
  await expect(bar.locator('.gallery__storage-copy')).toHaveAttribute('title', label);
  await expect(bar.getByRole('button', { name: '폴더 열기', exact: true })).toHaveCount(0);
  await bar.getByRole('button', { name: '경로 복사', exact: true }).click();
  await expect(page.locator('.toast').filter({ hasText: '폴더 경로를 복사했어요' })).toBeVisible();
  await expect(page.locator('.toast').filter({ hasText: '생성 이미지 폴더를 열었습니다.' })).toHaveCount(0);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(label);
  expect(opens).toBe(0);
});

async function openDrawingCanvas(page: Page) {
  await chooseFromMore(page.locator('.result-actions').first(), '영역 편집');
  await page.locator('.canvas-tool-picker__trigger').click();
  await page.getByRole('menuitem', { name: /펜/ }).click();
}
async function drawStroke(page: Page, offset: number) {
  const bounds = (await page.locator('.canvas-annotation-frame').first().boundingBox())!;
  await page.mouse.move(bounds.x + 80, bounds.y + offset);
  await page.mouse.down();
  await page.mouse.move(bounds.x + 160, bounds.y + offset + 30, { steps: 4 });
  await page.mouse.up();
}

test('canvas draft failure keeps edits and waits for explicit save retry', async ({ page }) => {
  const { filename, original, generations } = await openContinuationFixture(page);
  let writes = 0;
  const payloads: Array<{ annotations: { paths: unknown[] } }> = [];
  await page.route(`**/api/annotations/${filename}`, route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { annotations: null } });
    writes++; payloads.push(route.request().postDataJSON());
    return route.fulfill({ status: writes === 1 ? 500 : 200, json: { ok: writes !== 1 } });
  });
  await openDrawingCanvas(page); await drawStroke(page, 80);
  const failure = page.locator('.canvas-save-state[role="alert"]');
  await expect(failure).toContainText('캔버스 초안을 저장하지 못했습니다. 편집 내용은 유지됩니다.');
  await drawStroke(page, 140);
  await page.waitForTimeout(650); // Longer than the draft debounce: edits must not silently retry a failed save.
  expect(writes).toBe(1);
  await page.screenshot({ path: 'output/contract-cleanup/canvas-draft-failure.png' });
  await failure.getByRole('button', { name: '저장 다시 시도', exact: true }).click();
  await expect.poll(() => writes).toBe(2);
  expect(payloads[1].annotations.paths).toHaveLength(2);
  await expect(failure).toHaveCount(0);
  expect(Buffer.from(await (await page.request.get(`/generated/${filename}`)).body())).toEqual(original);
  expect(generations).toEqual([]);
});

test('canvas version failure keeps source and input and retries only the local save', async ({ page }) => {
  page.on('response', response => {
    if (response.url().includes('/api/canvas-versions')) console.log('fixture canvas response', response.request().method(), new URL(response.url()).pathname, response.status());
  });
  const { filename, original, generations } = await openContinuationFixture(page);
  const composer = page.getByRole('textbox', { name: /첨부한 이미지로 무엇을 만들지/, includeHidden: true });
  await composer.fill('Keep this edit input');
  await page.route(`**/api/annotations/${filename}`, route => route.fulfill({ json: { annotations: null, ok: true } }));
  let creates = 0, savedImage = '';
  const savedItem = () => ({ filename: 'mock-canvas-version.png', image: savedImage,
    canvasVersion: true, canvasSourceFilename: filename, annotationsBaked: true, annotationOnly: true });
  await page.route('**/api/canvas-versions?*', route => {
    creates++;
    savedImage = `data:image/png;base64,${route.request().postDataBuffer()!.toString('base64')}`;
    return route.fulfill({ status: creates === 1 ? 500 : 200,
      json: creates === 1 ? { error: 'Temporary local save failure' } : { item: savedItem() } });
  });
  await page.route('**/api/canvas-versions/*/annotation-bake', route => route.fulfill({ json: { item: savedItem() } }));
  await openDrawingCanvas(page); await drawStroke(page, 80);
  await page.locator('.canvas-toolbar').getByRole('button', { name: '저장', exact: true }).click();
  const failure = page.locator('.canvas-save-state[role="alert"]');
  await expect(failure).toBeVisible();
  expect(creates).toBe(1);
  await expect(composer).toHaveValue('Keep this edit input');
  await page.screenshot({ path: 'output/contract-cleanup/canvas-version-failure.png' });
  await failure.getByRole('button', { name: '저장 다시 시도', exact: true }).click();
  await expect.poll(() => creates).toBe(2);
  await expect(failure).toHaveCount(0);
  await expect(composer).toHaveValue('Keep this edit input');
  expect(Buffer.from(await (await page.request.get(`/generated/${filename}`)).body())).toEqual(original);
  expect(generations).toEqual([]);
});

test('saved canvas reconnects after reopening without another image write or generation', async ({ page }) => {
  const { filename, original, generations } = await openContinuationFixture(page);
  let creates = 0, bakes = 0, savedFilename = '';
  let savedBytes: Buffer;
  const originalItem = { filename, url: `/generated/${filename}`, prompt: 'Final saved prompt', provider: 'api', createdAt: 1 };
  const savedItem = () => ({ filename: savedFilename, image: `/generated/${savedFilename}`, url: `/generated/${savedFilename}`,
    canvasVersion: true, canvasSourceFilename: filename, annotationsBaked: true, annotationOnly: true });
  await page.route('**/api/history?*', route => route.fulfill({ json: { items: savedFilename ? [savedItem(), originalItem] : [originalItem] } }));
  await page.route(`**/api/annotations/${filename}`, route => route.fulfill({ json: { annotations: null, ok: true } }));
  await page.route('**/api/canvas-versions?*', async route => {
    creates++; savedBytes = route.request().postDataBuffer()!;
    savedFilename = await writeOriginal(page, savedBytes);
    return route.fulfill({ json: { item: savedItem() } });
  });
  await page.route('**/api/canvas-versions/*/annotation-bake', route => { bakes++; return route.fulfill({ json: { item: savedItem() } }); });
  await openDrawingCanvas(page); await drawStroke(page, 80);
  await page.evaluate((originalFilename) => {
    const descriptor = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src')!;
    Object.defineProperty(HTMLImageElement.prototype, 'src', { ...descriptor, set(value: string) {
      if (!this.isConnected && value === `/generated/${originalFilename}`) {
        queueMicrotask(() => this.dispatchEvent(new Event('error'))); return;
      }
      descriptor.set!.call(this, value);
    } });
  }, filename);
  await page.locator('.canvas-toolbar').getByRole('button', { name: '저장', exact: true }).click();
  const failure = page.locator('.canvas-save-state[role="alert"]');
  await expect(failure).toContainText('버전은 저장됐지만 연결하지 못했습니다.');
  expect(creates).toBe(1); expect(bakes).toBe(1);
  expect(await (await page.request.get(`/generated/${savedFilename}`)).body()).toEqual(savedBytes!);
  await page.screenshot({ path: 'output/canvas-connection/connection-failure.png' });
  await page.reload();
  // Reopen the original from the library; the pending receipt survives the new UI instance.
  await page.goto('/#home');
  const card = page.locator('.home-recent-card').filter({ has: page.locator(`img[src*="${filename}"]`) }).first();
  await card.locator('.home-recent-card__open').click();
  await openDrawingCanvas(page);
  await expect(failure).toContainText('버전은 저장됐지만 연결하지 못했습니다.');
  expect(creates).toBe(1); expect(bakes).toBe(1);
  await failure.getByRole('button', { name: '연결 다시 시도', exact: true }).click();
  await expect(failure).toHaveCount(0);
  expect(creates).toBe(1); expect(bakes).toBe(1);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('imggen2.canvas.connection.v1')!))).toEqual({});
  expect(await (await page.request.get(`/generated/${savedFilename}`)).body()).toEqual(savedBytes!);
  expect(await (await page.request.get(`/generated/${filename}`)).body()).toEqual(original);
  expect(generations).toEqual([]);
});

test('KIE is a development lane: the product provider list omits it unless it is the stored selection', async ({ page }) => {
  const { generations } = await openContinuationFixture(page);
  // The lane list is the astryx Selector: its rows are options of a list that is not shown until it is opened, so they are read as attached, not "visible".
  await expect(laneRow(page, 'GPT').first()).toBeAttached();
  await expect(laneRow(page, /KIE/)).toHaveCount(0);
  // The selected lane stays listed even where the build hides it, so a stored KIE selection keeps its own row.
  await page.evaluate(() => localStorage.setItem('imggen2.generationDefaults', JSON.stringify({ provider: 'kie' })));
  await page.reload();
  await expect(laneRow(page, /KIE/)).toHaveCount(1);
  await expectRowSelected(laneRow(page, /KIE/));
  await expect(laneTrigger(page)).toContainText('KIE');
  await page.screenshot({ path: 'output/kie/provider-prepared.png' });
  expect(generations).toEqual([]);
});
