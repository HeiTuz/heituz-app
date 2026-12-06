import { verifyKieBackgroundWindow } from "./preview-kie-background-verification.mjs";
import { existsSync } from 'node:fs';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { KIE_ASPECT_RATIOS } from '../../lib/kie/schema.js';
import { KIE_RESOLUTIONS, kieCombinationSupported, kieSizeValue } from '../../lib/kie/options.js';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(contents, expression) {
  for (let i = 0; i < 150; i++) {
    if (await contents.executeJavaScript(expression)) return;
    await pause(100);
  }
  throw Error('KIE preview rendering timed out');
}
async function snapshot(contents) {
  return contents.executeJavaScript(`(() => {
    const s = window.__imggen2PreviewStore.getState();
    const root = document.querySelector('.kie-size-options');
    return { provider: s.provider, model: s.imageModel, size: s.getResolvedSize(),
      modelLabel: document.querySelector('.gen-provider-model__select--model')?.textContent,
      ratioLabel: root?.querySelector('[role=combobox]')?.textContent,
      resolutions: [...(root?.querySelectorAll('button[data-value]') ?? [])].filter(b => ['1K','2K','4K'].includes(b.dataset.value)).map(b => ({ value: b.dataset.value, disabled: b.disabled })),
      unconnected: document.body.textContent.includes('KIE 서버 키가 연결되지 않았습니다') };
  })()`);
}
async function verifyOptions(app, win, rootDir, requests) {
  const contents = win.webContents, output = join(rootDir, 'output/electron-restart');
  await mkdir(output, { recursive: true });
  await waitFor(contents, '!!window.__imggen2PreviewStore?.getState().activeSessionId');
  await contents.executeJavaScript(`(() => {
    const s = window.__imggen2PreviewStore.getState(); s.setUIMode('classic'); location.hash = 'create';
    s.setProvider('kie'); window.__imggen2PreviewStore.setState({ rightPanelOpen: true });
  })()`);
  await waitFor(contents, "!!document.querySelector('.kie-size-options')");
  const states = [];
  for (const ratio of KIE_ASPECT_RATIOS) for (const resolution of KIE_RESOLUTIONS) {
    if (!kieCombinationSupported(ratio, resolution)) continue;
    const size = kieSizeValue(ratio, resolution);
    await contents.executeJavaScript(`window.__imggen2PreviewStore.getState().setSizePreset(${JSON.stringify(size)})`);
    await waitFor(contents, `document.querySelector('.kie-size-options button[data-value="${resolution}"]')?.getAttribute('aria-pressed') === 'true'`);
    const state = await snapshot(contents); assert.equal(state.size, size); states.push(state);
    for (const entry of state.resolutions) assert.equal(entry.disabled, !kieCombinationSupported(ratio, entry.value));
  }
  assert.equal(states.length, 40); assert.ok(states.every(s => s.model === 'gpt-image-2-text-to-image' && s.unconnected));
  await contents.executeJavaScript("window.__imggen2PreviewStore.getState().setSizePreset('kie:16:9:4K')");
  await pause(300);
  const capture = await contents.capturePage(); await writeFile(join(output, 'kie-options.png'), capture.toPNG());
  const health = await (await fetch('http://127.0.0.1:34333/api/health')).json();
  assert.equal(health.offlinePreview, true); assert.equal(health.root, rootDir);
  assert.ok(requests.every(r => r.method !== 'POST' || r.path === '/api/sessions'));
  await writeFile(join(output, 'kie-options.json'), JSON.stringify({ ok: true, phase: 'kie-options', pid: process.pid,
    rendererPid: contents.getOSProcessId(), serverPid: health.pid, root: rootDir, userData: app.getPath('userData'),
    visible: win.isVisible(), electron: process.versions.electron, states, requests, generationRequests: 0, uiClickVerified: false }, null, 2));
}
// Existing preview hook only: strict owned staging marker, isolated profile and
// normal app.quit lifecycle. No generation button, auth, OS input, or debugger.
export function installPreviewKieVerification(app, win, rootDir) {
  if (!['kie-options','kie-background'].includes(process.env.IMGGEN2_PREVIEW_VERIFY_RESTART)
    || !/^\/(?:private\/)?tmp\/imggen2-electron-restart-[^/]+\/app$/.test(rootDir)
    || !existsSync(join(rootDir, '.restart-fixture-owned'))) return;
  const requests = [];
  win.webContents.session.webRequest.onCompleted(details => {
    const path = new URL(details.url).pathname;
    if (path.startsWith('/api/')) requests.push({ method: details.method, path, status: details.statusCode });
  });
  const task = (async () => {
    assert.equal(await readFile(join(rootDir, '.restart-fixture-owned'), 'utf8'), 'temporary-offline-test\n');
    if (process.env.IMGGEN2_PREVIEW_VERIFY_RESTART === 'kie-background') {
      await waitFor(win.webContents, '!!window.__imggen2PreviewStore?.getState().activeSessionId');
      await mkdir(join(rootDir,'output/electron-restart'), {recursive:true});
      await win.webContents.executeJavaScript("window.__imggen2PreviewStore.getState().setUIMode('classic'); location.hash='create'; window.__imggen2PreviewStore.getState().setProvider('kie'); window.__imggen2PreviewStore.setState({rightPanelOpen:true})");
      await waitFor(win.webContents, "!!document.querySelector('.kie-size-options')");
      await verifyKieBackgroundWindow(app, win, rootDir, requests);
    } else await verifyOptions(app, win, rootDir, requests);
  })();
  void task.catch(async error => {
    await mkdir(join(rootDir, 'output/electron-restart'), { recursive: true });
    await writeFile(join(rootDir, 'output/electron-restart', `${process.env.IMGGEN2_PREVIEW_VERIFY_RESTART}-error.json`), JSON.stringify({ error: error.message }));
  }).finally(async () => { await win.webContents.session.flushStorageData(); app.quit(); });
}
