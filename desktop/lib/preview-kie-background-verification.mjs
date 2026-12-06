import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(contents, expression) {
  for (let i = 0; i < 100; i++) { if (await contents.executeJavaScript(expression)) return; await pause(100); }
  throw Error('KIE background preview timed out');
}
async function state(contents) {
  return contents.executeJavaScript(`(() => {
    const s = window.__imggen2PreviewStore.getState();
    return {provider:s.provider, model:s.imageModel, size:s.getResolvedSize(), storedSize:s.sizePreset,
      background:[...document.querySelectorAll('.kie-background-options button')].map(b=>({value:b.dataset.value, selected:b.getAttribute('aria-pressed')==='true', disabled:b.disabled, label:b.textContent})),
      unavailable:!!document.querySelector('.kie-background-unavailable'), kiePicker:!!document.querySelector('.kie-size-options')};
  })()`);
}
async function values(contents) {
  await contents.executeJavaScript("window.__imggen2PreviewStore.getState().setSizePreset('kie:16:9:1K')");
  await waitFor(contents, "document.querySelector('.kie-background-options button[data-value=default]')?.getAttribute('aria-pressed') === 'true'");
  const states = [await state(contents)];
  assert.deepEqual(states[0].background.map(b=>b.value), ['default','auto','opaque','transparent']);
  for (const value of ['auto','opaque','transparent']) {
    await contents.executeJavaScript(`document.querySelector('.kie-background-options button[data-value="${value}"]').click()`);
    await waitFor(contents, `window.__imggen2PreviewStore.getState().getResolvedSize()==='kie:16:9:1K:${value}'`);
    await waitFor(contents, `document.querySelector('.kie-background-options button[data-value="${value}"]')?.getAttribute('aria-pressed') === 'true'`);
    states.push(await state(contents));
  }
  return states;
}
async function transitions(contents, output) {
  const states = [];
  for (const resolution of ['2K','4K']) {
    await contents.executeJavaScript(`document.querySelector('.kie-size-options button[data-value="${resolution}"]').click()`);
    await waitFor(contents, `window.__imggen2PreviewStore.getState().getResolvedSize()==='kie:16:9:${resolution}' && !document.querySelector('.kie-background-options')`);
    const current = await state(contents); assert.equal(current.background.length, 0); assert.equal(current.unavailable, true); states.push(current);
    if (resolution === '2K') await writeFile(join(output,'kie-background-2k.png'), (await contents.capturePage()).toPNG());
  }
  await contents.executeJavaScript("document.querySelector('.kie-size-options button[data-value=\"1K\"]').click()");
  await waitFor(contents, "document.querySelector('.kie-background-options button[data-value=default]')?.getAttribute('aria-pressed')==='true'");
  states.push(await state(contents));
  await contents.executeJavaScript("window.__imggen2PreviewStore.getState().setSizePreset('kie:16:9:1K:transparent'); window.__imggen2PreviewStore.getState().setImageModel('gpt-5.4')");
  await waitFor(contents, "window.__imggen2PreviewStore.getState().provider!=='kie' && !document.querySelector('.kie-size-options')");
  const other = await state(contents); assert.equal(other.size,'1024x1024'); states.push(other);
  await contents.executeJavaScript("window.__imggen2PreviewStore.getState().setProvider('kie'); window.__imggen2PreviewStore.getState().setSizePreset('kie:16:9:1K:transparent')");
  await waitFor(contents, "document.querySelector('.kie-background-options button[data-value=transparent]')?.getAttribute('aria-pressed')==='true'");
  states.push(await state(contents));
  return states;
}
async function operatorNotice(contents) {
  await contents.executeJavaScript("window.__imggen2PreviewStore.getState().openReadinessPopup()");
  await waitFor(contents, "!!document.querySelector('.provider-readiness')");
  const notice = await contents.executeJavaScript(`(() => {
    const dialog = document.querySelector('.provider-readiness');
    return { text:dialog.textContent, actions:[...dialog.querySelectorAll('.modal__actions button')].map(b=>b.textContent),
      inputs:dialog.querySelectorAll('input').length };
  })()`);
  assert.equal(notice.actions.length, 1); assert.equal(notice.inputs, 0);
  await contents.executeJavaScript("document.querySelector('.provider-readiness .modal__actions button').click()");
  await waitFor(contents, "!document.querySelector('.provider-readiness')");
  return notice;
}
export async function verifyKieBackgroundWindow(app, win, rootDir, requests) {
  const output = join(rootDir,'output/electron-restart'), c = win.webContents;
  const backgrounds = await values(c), changes = await transitions(c, output);
  const internalOperatorNotice = await operatorNotice(c);
  await pause(200); await writeFile(join(output,'kie-background.png'), (await c.capturePage()).toPNG());
  assert.ok(requests.every(r=>r.method!=='POST'||r.path==='/api/sessions'));
  const health = await (await fetch('http://127.0.0.1:34333/api/health')).json();
  assert.equal(health.offlinePreview,true); assert.equal(health.root,rootDir);
  await writeFile(join(output,'kie-background.json'),JSON.stringify({ok:true, phase:'kie-background',
    pid:process.pid, rendererPid:c.getOSProcessId(), serverPid:health.pid, root:rootDir, userData:app.getPath('userData'),
    visible:win.isVisible(), electron:process.versions.electron, backgrounds, changes, internalOperatorNotice, requests,
    generationRequests:0, domButtonClicks:true, osMouseClickVerified:false},null,2));
}
