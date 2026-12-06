import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(contents, expression) {
  for (let i = 0; i < 150; i++) { if (await contents.executeJavaScript(expression)) return; await pause(100); }
  throw Error('KIE recovery window timed out');
}
async function seedWindow(contents) {
    await contents.executeJavaScript(`(async () => {
      const store = window.__imggen2PreviewStore;
      const ids = [store.getState().addRootNode(), store.getState().addRootNode(), store.getState().addRootNode()];
      store.setState({ graphNodes: store.getState().graphNodes.map((node, i) => ({...node, data: {...node.data,
        prompt: 'Editable ' + ['a','b','unknown'][i], provider: 'kie', model: 'gpt-image-2-text-to-image',
        status: 'pending', pendingRequestId: 'fixture-job-' + ['a','b','unknown'][i],
        kieTaskId: i < 2 ? 'fixture-task-' + ['a','b'][i] : null, kieTaskState: i === 0 ? 'accepted' : i === 1 ? 'success' : 'unknown' }})) });
      await store.getState().flushGraphSave('manual');
      const response = await fetch('/api/fixture/kie-seed', {method:'POST', headers:{'content-type':'application/json'},
        body: JSON.stringify({sessionId: store.getState().activeSessionId, ids})});
      if (!response.ok) throw Error('Seed fixture rejected');
      localStorage.setItem('imggen2.inFlight', JSON.stringify(ids.map((id,i) => ({id:'fixture-job-'+['a','b','unknown'][i],
        prompt:'Editable '+['a','b','unknown'][i], kind:'node', sessionId:store.getState().activeSessionId, clientNodeId:id,
        startedAt:Date.now(), kieTaskId:i<2?'fixture-task-'+['a','b'][i]:null, kieTaskState:i<2?'accepted':'unknown'}))));
    })()`);
}
async function verify(app, win, rootDir, phase) {
  const c = win.webContents, output = join(rootDir, 'output/electron-restart'); await mkdir(output, { recursive: true });
  await waitFor(c, '!!window.__imggen2PreviewStore?.getState().activeSessionId && !window.__imggen2PreviewStore.getState().sessionLoading');
  await c.executeJavaScript("window.__imggen2PreviewStore.getState().setUIMode('node'); location.hash='node'");
  if (phase === 'kie-recovery-seed') {
    await seedWindow(c);
  } else {
    await waitFor(c, 'window.__imggen2PreviewStore.getState().graphNodes.filter(n=>n.data.status==="ready" && n.data.kieTaskState==="success").length===2');
  }
  const state = await c.executeJavaScript(`({ sessionId:window.__imggen2PreviewStore.getState().activeSessionId,
    nodes:window.__imggen2PreviewStore.getState().graphNodes.map(n=>({id:n.id, data:n.data})),
    inFlight:window.__imggen2PreviewStore.getState().inFlight, toast:window.__imggen2PreviewStore.getState().toast })`);
  const proof = await (await fetch('http://127.0.0.1:34333/api/fixture/kie-proof')).json();
  assert.equal(proof.realProviderRequests, 0); assert.ok(proof.calls.every(call => call.method === 'GET'));
  if (phase !== 'kie-recovery-seed') {
    assert.equal(proof.calls.length, phase === 'kie-recovery-reopen' ? 1 : 0);
    assert.equal(proof.downloads.length, phase === 'kie-recovery-reopen' ? 2 : 0);
    for (const label of ['a', 'b']) {
      const node = state.nodes.find(n => n.data.kieTaskId === 'fixture-task-' + label);
      assert.equal(node.data.status, 'ready'); assert.equal(node.data.prompt, 'Editable ' + label);
    }
    assert.equal(proof.receipts.find(row => row.requestId === 'fixture-job-unknown').status, 'unknown');
  }
  await pause(250);
  await writeFile(join(output, `${phase}.png`), (await c.capturePage()).toPNG());
  const health = await (await fetch('http://127.0.0.1:34333/api/health')).json();
  await writeFile(join(output, `${phase}.json`), JSON.stringify({ ok:true, phase, pid:process.pid, serverPid:health.pid,
    rendererPid:c.getOSProcessId(), root:rootDir, userData:app.getPath('userData'), visible:win.isVisible(),
    electron:process.versions.electron, state, proof, uiClickVerified:false }, null, 2));
}
export function installPreviewKieRecoveryVerification(app, win, rootDir) {
  const phase = process.env.IMGGEN2_PREVIEW_VERIFY_RESTART;
  if (!['kie-recovery-seed','kie-recovery-reopen','kie-recovery-again'].includes(phase)
    || !/^\/(?:private\/)?tmp\/imggen2-electron-restart-[^/]+\/app$/.test(rootDir)
    || !existsSync(join(rootDir, '.restart-fixture-owned'))) return;
  void (async () => {
    assert.equal(await readFile(join(rootDir, '.restart-fixture-owned'),'utf8'), 'temporary-offline-test\n');
    await verify(app, win, rootDir, phase);
  })().catch(async error => {
    await mkdir(join(rootDir,'output/electron-restart'),{recursive:true});
    await writeFile(join(rootDir,'output/electron-restart',`${phase}-error.json`),JSON.stringify({error:error.message}));
  }).finally(async () => { await win.webContents.session.flushStorageData(); app.quit(); });
}
