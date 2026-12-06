import test from 'node:test';
import assert from 'node:assert/strict';
import { build, stop } from 'esbuild';
import { runInNewContext } from 'node:vm';

/**
 * The hook behind Settings > MPW (ui/src/hooks/useMpwBundle.ts) and the three requests it makes (ui/src/lib/mpwBundle.ts),
 * run as they are: React's hooks are stood in for by a small store, the server by a `fetch` that answers from a list, and
 * the desktop app by a bridge object. Nothing waits for time: a test waits for the state change a request ends in.
 */

const bundled = await build({ stdin: { contents: `export * from './ui/src/hooks/useMpwBundle.ts';`, resolveDir: process.cwd() },
  bundle: true, write: false, format: 'cjs', platform: 'node', define: { 'import.meta.env': '{}' }, external: ['react'], logLevel: 'silent' });
stop();

const ORIGIN = 'http://127.0.0.1:40123';
const status = (patch = {}) => ({
  active: { version: '3.4.2', origin: 'bundled' }, bundled: { version: '3.4.2' }, pending: { version: '3.4.3' }, downloaded: true,
  next: { version: '3.4.3', origin: 'updated' }, lastCheck: null, autoUpdate: { running: true, setting: true, source: 'default' }, keysReady: true, ...patch,
});
const ok = (bundle, extra = {}) => ({ status: 200, body: { ...extra, bundle } });
const refusal = (code, httpStatus) => ({ status: httpStatus, body: { error: { code, message: code } } });

/** A desktop bridge: `ownership` is what `getStatus` answers; `announce` is the main process telling of a change. */
function desktopApp({ ownership = 'owner', getStatus, restartServer } = {}) {
  const listeners = new Set(), restarts = [];
  return {
    restarts, listeners, announce: next => { for (const listener of [...listeners]) listener(next); },
    bridge: {
      platform: 'darwin',
      getStatus: getStatus ?? (async () => ({ state: 'running', ownership })),
      onStatus: listener => { listeners.add(listener); return () => listeners.delete(listener); },
      restartServer: restartServer ?? (async () => { restarts.push('restart'); }),
    },
  };
}

/** The hook mounted once: `answers` are what the server says, in order, to the requests it gets. */
function mount({ answers = [], desktop } = {}) {
  const hooks = [], effects = [], requests = [], waiters = [];
  let cursor = 0, cleanup;
  const changed = () => { for (const resolve of waiters.splice(0)) resolve(); };
  const react = {
    useState(initial) { const i = cursor++; if (!(i in hooks)) hooks[i] = initial; return [hooks[i], next => { hooks[i] = next; changed(); }]; },
    useRef(initial) { const i = cursor++; return hooks[i] ??= { current: initial }; },
    useEffect(effect) { const i = cursor++; if (!(i in hooks)) { hooks[i] = true; effects.push(effect); } },
    useCallback: callback => callback,
  };
  const fetch = async (url, init = {}) => {
    requests.push([init.method ?? 'GET', String(url), init.body === undefined ? undefined : JSON.parse(init.body)]);
    const answer = answers.shift();
    if (!answer) throw new TypeError('fetch failed');
    return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'Content-Type': 'application/json' } });
  };
  const module = { exports: {} };
  runInNewContext(bundled.outputFiles[0].text, { module, exports: module.exports, require: name => (name === 'react' ? react : assert.fail(`unexpected module ${name}`)),
    window: { location: { href: `${ORIGIN}/`, origin: ORIGIN }, ...(desktop ? { imggen2Desktop: desktop.bridge } : {}) },
    fetch, Response, URL, Headers }, { timeout: 2000 });
  const read = () => { cursor = 0; return module.exports.useMpwBundle(); };
  return {
    requests, read,
    /** Resolves at the next state change; whatever the same step sets after it is in place when the wait returns. */
    settled: () => new Promise(resolve => { waiters.push(resolve); }),
    /** The first render and its effect, up to the state the first read ends in. */
    async open() {
      read();
      const loaded = this.settled();
      for (const effect of effects.splice(0)) cleanup = effect();
      await loaded;
      return read();
    },
    close: () => cleanup?.(),
  };
}

test('in a browser: the status the server answers is shown as it is, and there is no restart to ask for', async () => {
  const page = mount({ answers: [ok(status())] });
  const model = await page.open();
  assert.deepEqual(page.requests, [['GET', '/api/mpw/bundle', undefined]]);
  assert.deepEqual(model.bundle, status(), 'the status itself, out of its envelope');
  assert.deepEqual([model.readFailed, model.saveFailed, model.reverted, model.guest, model.restartFailed], [false, false, false, false, false]);
  assert.equal(model.restart, null);
});

test('in the desktop app with its own server: the restart goes through the app, and the status is read again after it', async () => {
  const app = desktopApp();
  const page = mount({ answers: [ok(status()), ok(status({ lastCheck: { at: '2026-11-10T09:00:00.000Z', outcome: 'current' } }))], desktop: app });
  const model = await page.open();
  assert.equal(typeof model.restart, 'function');
  assert.equal(model.guest, false);
  await model.restart();
  assert.deepEqual(app.restarts, ['restart']);
  assert.deepEqual(page.requests.map(([method, url]) => `${method} ${url}`), ['GET /api/mpw/bundle', 'GET /api/mpw/bundle']);
  assert.deepEqual([page.read().restartFailed, page.read().saveFailed, page.read().bundle.lastCheck?.outcome], [false, false, 'current']);
});

test('in the desktop app on a server another program started: no restart is offered, from the first status shown', async () => {
  const app = desktopApp({ ownership: 'guest' });
  const page = mount({ answers: [ok(status())], desktop: app });
  const model = await page.open();
  assert.deepEqual([model.restart, model.guest], [null, true]);
  assert.deepEqual(model.bundle, status());
  assert.deepEqual(app.restarts, []);
  // The app takes the server over while the page is open, and loses it again.
  app.announce({ state: 'running', ownership: 'owner' });
  assert.deepEqual([typeof page.read().restart, page.read().guest], ['function', false]);
  app.announce({ state: 'running', ownership: 'guest' });
  assert.deepEqual([page.read().restart, page.read().guest], [null, true]);
});

test('an app that cannot say whose server it is is taken as its owner, and a restart it refuses is a failed restart', async () => {
  const refused = [];
  const app = desktopApp({ getStatus: async () => { throw new Error('ipc'); },
    restartServer: async () => { refused.push('restart'); throw new Error('refused while a server another program started is in use'); } });
  const page = mount({ answers: [ok(status()), ok(status())], desktop: app });
  const model = await page.open();
  assert.equal(typeof model.restart, 'function');
  await model.restart();
  assert.deepEqual(refused, ['restart']);
  const after = page.read();
  assert.deepEqual([after.restartFailed, after.saveFailed], [true, false], 'not a setting that was not saved');
  assert.deepEqual(after.bundle, status(), 'what the server still runs is read again');
});

test('the switch is saved by its own request, and a save the server refuses keeps what was shown', async () => {
  const off = status({ autoUpdate: { running: true, setting: false, source: 'file' }, next: { version: '3.4.2', origin: 'bundled' } });
  const page = mount({ answers: [ok(status()), ok(off), refusal('MPW_AUTO_UPDATE_ENV_LOCKED', 409)] });
  const model = await page.open();
  await model.setAutoUpdate(false);
  assert.deepEqual(page.requests[1], ['POST', '/api/mpw/bundle/auto-update', { enabled: false }]);
  assert.deepEqual([page.read().bundle, page.read().saveFailed], [off, false]);
  await page.read().setAutoUpdate(true);
  assert.deepEqual(page.requests[2], ['POST', '/api/mpw/bundle/auto-update', { enabled: true }]);
  assert.deepEqual([page.read().bundle, page.read().saveFailed, page.read().reverted], [off, true, false]);
});

test('going back is its own request: it is marked as done only when the server did it, and a later change clears the mark', async () => {
  const back = status({ pending: null, downloaded: false, next: { version: '3.4.2', origin: 'bundled' }, autoUpdate: { running: true, setting: false, source: 'file' } });
  const on = status({ pending: null, downloaded: false, next: { version: '3.4.2', origin: 'bundled' } });
  const page = mount({ answers: [ok(status()), refusal('MPW_UPDATE_SETTING_FAILED', 500), ok(back, { discarded: true }), ok(on)] });
  const model = await page.open();
  await model.revert();
  assert.deepEqual(page.requests[1], ['POST', '/api/mpw/bundle/revert', {}]);
  assert.deepEqual([page.read().saveFailed, page.read().reverted, page.read().bundle], [true, false, status()]);
  await page.read().revert();
  assert.deepEqual([page.read().saveFailed, page.read().reverted, page.read().bundle], [false, true, back]);
  await page.read().setAutoUpdate(true);
  assert.deepEqual([page.read().reverted, page.read().bundle], [false, on]);
});

test('a status that cannot be read is a failed read, whether the server refuses or does not answer', async () => {
  for (const answers of [[refusal('INTERNAL', 500)], []]) {
    const page = mount({ answers });
    const model = await page.open();
    assert.deepEqual([model.bundle, model.readFailed], [null, true]);
  }
});

test('a page that was closed takes no late answer and no further word from the app', async () => {
  const app = desktopApp({ ownership: 'guest' });
  const page = mount({ answers: [ok(status()), ok(status({ pending: null }))], desktop: app });
  const model = await page.open();
  page.close();
  assert.equal(app.listeners.size, 0);
  await model.setAutoUpdate(false);
  assert.deepEqual(page.read().bundle, status(), 'the answer came after the page was gone');
});
