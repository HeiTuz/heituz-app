import assert from "node:assert/strict";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { existsSync } from "node:fs";

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(contents, expression) {
  for (let i = 0; i < 150; i++) {
    if (await contents.executeJavaScript(expression)) return;
    await pause(100);
  }
  throw new Error(`Restart verification timed out: ${expression}`);
}

function snapshot() {
  // Serialized into the renderer by executeJavaScript, never called in Node.
  // eslint-disable-next-line no-undef
  const s = window.__imggen2PreviewStore.getState();
  return { sessionId: s.activeSessionId, graphVersion: s.activeSessionGraphVersion,
    nodes: s.graphNodes.map(n => ({ id: n.id, type: n.type, position: n.position, data: {
      imageUrl: n.data.imageUrl, provider: n.data.provider, model: n.data.model, size: n.data.size,
      prompt: n.data.prompt, references: n.data.referenceImages ?? [], serverNodeId: n.data.serverNodeId ?? null,
    } })), edges: s.graphEdges, refsStorage: localStorage.getItem("imggen2.nodeRefs.v1"),
    activeStorage: localStorage.getItem("imggen2.activeSessionId") };
}

function comparable(state) {
  return { ...state, graphVersion: 0, nodes: state.nodes.map(node => ({ ...node,
    data: { ...node.data, provider: node.data.provider ?? null,
      model: node.data.model ?? null, size: node.data.size ?? null } })) };
}

async function seed(contents) {
  return contents.executeJavaScript(`(async () => {
    const store = window.__imggen2PreviewStore;
    store.getState().setUIMode('node'); location.hash = 'node';
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL1sAAAAASUVORK5CYII=';
    const source = store.getState().createRootNodeFromHistoryItem({
      image: png, url: '/generated/restart-source.png', filename: 'restart-source.png',
      prompt: 'Fixture final prompt', userPrompt: 'Editable original input', provider: 'api',
      model: 'gpt-5.4', size: '1024x1024', nodeId: null });
    const child = store.getState().addChildNode(source);
    store.getState().updateNodePrompt(child, 'Editable child instruction');
    store.getState().addNodeReferenceDataUrl(source, png);
    store.getState().addNodeReferenceDataUrl(child, png);
    await store.getState().flushGraphSave('manual');
    return (${snapshot.toString()})();
  })()`);
}

async function verifyWindow(app, win, rootDir, phase, requests) {
  const contents = win.webContents;
  const output = join(rootDir, "output", "electron-restart");
  await mkdir(output, { recursive: true });
  await waitFor(contents, "!!window.__imggen2PreviewStore?.getState().activeSessionId && !window.__imggen2PreviewStore.getState().sessionLoading");
  let state = phase === "seed" ? await seed(contents) : await contents.executeJavaScript(`(${snapshot.toString()})()`);
  const expectedPath = join(output, "expected.json");
  if (phase === "seed") {
    assert.equal(state.nodes.length, 2);
    assert.equal(state.nodes[0].data.imageUrl, "/generated/restart-source.png");
    assert.equal(state.nodes[0].data.provider, "api");
    assert.equal(state.nodes[0].data.prompt, "Editable original input");
    assert.equal(state.nodes[0].data.references.length, 1);
    assert.equal(state.nodes[1].data.references.length, 1);
    assert.equal(state.edges.length, 1);
    assert.ok(state.graphVersion > 0);
  } else {
    const expected = JSON.parse(await readFile(expectedPath, "utf8"));
    // Autosave / unload save may legitimately advance the optimistic version.
    assert.ok(state.graphVersion >= expected.graphVersion);
    assert.deepEqual(comparable(state), comparable(expected));
  }
  await contents.executeJavaScript("location.hash = 'node'; window.__imggen2PreviewStore.getState().setUIMode('node')");
  await waitFor(contents, "document.querySelectorAll('.react-flow__node').length === 2");
  await waitFor(contents, "[...document.images].some(i => i.src.endsWith('/generated/restart-source.png') && i.complete && i.naturalWidth > 0)");
  await pause(500);
  if (phase === "seed") {
    await contents.executeJavaScript("window.__imggen2PreviewStore.getState().flushGraphSave('manual')");
    state = await contents.executeJavaScript(`(${snapshot.toString()})()`);
    await writeFile(expectedPath, JSON.stringify(state, null, 2));
  }
  const capture = await contents.capturePage();
  await writeFile(join(output, `${phase}.png`), capture.toPNG());
  const health = await (await fetch("http://127.0.0.1:34333/api/health")).json();
  assert.equal(health.offlinePreview, true);
  assert.equal(health.root, rootDir);
  const report = { phase, ok: true, pid: process.pid, rendererPid: contents.getOSProcessId(),
    serverPid: health.pid, electron: process.versions.electron, userData: app.getPath("userData"),
    url: contents.getURL(), visible: win.isVisible(), capture: capture.getSize(), state,
    requests, uiClickVerified: false, quit: "app.quit() through existing lifecycle" };
  assert.ok(requests.every(r => r.method !== "POST" || r.path === "/api/sessions"));
  await writeFile(join(output, `${phase}.json`), JSON.stringify(report, null, 2));
}

// Explicit fixture marker + staging-only renderer bridge: never an installed/user profile.
export function installPreviewRestartVerification(app, win, rootDir) {
  const phase = process.env.IMGGEN2_PREVIEW_VERIFY_RESTART;
  if (!["seed", "reopen"].includes(phase) || !existsSync(join(rootDir, ".restart-fixture-owned"))) return;
  const requests = [];
  win.webContents.session.webRequest.onCompleted((details) => {
    const path = new URL(details.url).pathname;
    if (path.startsWith("/api/")) requests.push({ method: details.method, path, status: details.statusCode });
  });
  const task = (async () => {
    assert.equal(await readFile(join(rootDir, ".restart-fixture-owned"), "utf8"), "temporary-offline-test\n");
    await verifyWindow(app, win, rootDir, phase, requests);
  })();
  void task.catch(async error => {
    await mkdir(join(rootDir, "output", "electron-restart"), { recursive: true });
    await writeFile(join(rootDir, "output", "electron-restart", `${phase}-error.json`), JSON.stringify({ error: error.message, pid: process.pid }));
    console.error(`[offline-preview] restart verification failed: ${error.message}`);
  }).finally(async () => {
    await win.webContents.session.flushStorageData();
    app.quit();
  });
}
