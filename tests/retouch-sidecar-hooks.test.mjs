import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import { build, stop } from 'esbuild';
import { runInNewContext } from 'node:vm';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, readFile, mkdir, copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { MEDIAPIPE_FACE_VERSION } from '../shared/retouchBake.ts';

// Run the actual hooks. Only the browser GPU/PNG encoder, React scheduling and HTTP boundary are replaced.
const result = await build({ entryPoints: ['ui/src/components/canvas-mode/retouch/useCanvasRetouch.ts'],
  bundle: true, write: false, format: 'cjs', platform: 'node', external: ['react'], logLevel: 'silent',
  plugins: [{ name: 'retouch-browser-edges', setup(builder) {
    const edges = /(?:\/lib\/api|\/retouch\/png|\/useRetouchGpu|\/useRetouchDetection|\/useRetouchSkinTool|\/useRetouchCompare|(?:^|\/)i18n)$/;
    builder.onResolve({ filter: edges }, args => ({ path: args.path.split('/').at(-1), namespace: 'fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({ contents: {
      api: 'export const createCanvasVersion = payload => __fixture.save(payload);',
      png: 'export const pixelsToPngBlob = async () => __fixture.png ?? new Blob(["encoded PNG"]);',
      useRetouchGpu: 'export const useRetouchGpu = args => ({ renderFull: () => { __fixture.rendered.push(args.recipe); return {}; } });',
      useRetouchDetection: 'export const useRetouchDetection = (open) => { __fixture.detections.push({open}); return {status:"idle",result:null}; };',
      useRetouchSkinTool: 'export const useRetouchSkinTool = () => ({});',
      useRetouchCompare: 'export const useRetouchCompare = () => ({showOriginal:false});',
      i18n: 'export const useI18n = () => ({locale:"ko"});',
    }[args.path], loader: 'js' }));
  } }],
});
stop();
const mediapipe = { backend: 'mediapipe', version: MEDIAPIPE_FACE_VERSION, topology: 'mediapipe-478' };
const bake = { schema: 'imggen2.retouch-bake.v1', pixels: 'baked', detector: mediapipe };

function fixture(savedBake, fail = false, saveToApi = null) {
  const slots = []; let cursor = 0, dirty = false, effects = [];
  const same = (a, b) => a && b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const react = {
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = { value: typeof initial === 'function' ? initial() : initial,
        set(next) { const value = typeof next === 'function' ? next(slots[i].value) : next;
          if (!Object.is(value, slots[i].value)) { slots[i].value = value; dirty = true; } } };
      return [slots[i].value, slots[i].set];
    },
    useCallback(callback, deps) { const i = cursor++; if (!same(slots[i]?.deps, deps)) slots[i] = { deps, callback }; return slots[i].callback; },
    useEffect(effect, deps) { const i = cursor++; if (!same(slots[i], deps)) { slots[i] = deps; effects.push(effect); } },
    useRef(initial) { const i = cursor++; if (!(i in slots)) slots[i] = { current: initial }; return slots[i]; },
    useMemo(make, deps) { const i = cursor++; if (!same(slots[i]?.deps, deps)) slots[i] = { deps, value: make() }; return slots[i].value; },
    useReducer(reducer, initial, init) {
      const i = cursor++;
      if (!(i in slots)) {
        slots[i] = { state: init ? init(initial) : initial };
        slots[i].dispatch = action => {
          const next = reducer(slots[i].state, action);
          if (!Object.is(next, slots[i].state)) { slots[i].state = next; dirty = true; }
        };
      }
      return [slots[i].state, slots[i].dispatch];
    },
  };
  const f = { rendered: [], detections: [], saves: [], states: [], toasts: [], items: [],
    async save(payload) {
      f.saves.push(payload);
      if (fail) throw new Error('sidecar write failed');
      if (saveToApi) return saveToApi(payload);
      return { item: { image: '/generated/saved.png', filename: 'canvas-saved.png', canvasVersion: true,
        canvasMergedAt: 2, retouchBake: JSON.parse(JSON.stringify(payload.retouchBake)) } };
    },
  };
  const module = { exports: {} };
  runInNewContext(result.outputFiles[0].text, { module, exports: module.exports, __fixture: f,
    require: name => { assert.equal(name, 'react'); return react; }, Blob, console,
    window: { matchMedia: () => ({ matches: false }), addEventListener() {}, removeEventListener() {} },
    // The apply waits one painted frame before it renders; here the frame and the timer that follows it run at once.
    requestAnimationFrame: callback => { callback(0); return 0; }, setTimeout: callback => { callback(); return 0; },
  });
  const photo = { image: '/generated/original.png', filename: 'original.png', ...(savedBake ? { retouchBake: savedBake } : {}) };
  const args = { active: true, initialRequested: true, blocked: false, canvasZoom: 1, currentImage: photo, canvasDisplayImage: photo,
    imageElementRef: { current: null }, canvasSourceImageRef: { current: photo }, lastMergedDataUrlRef: { current: null },
    setCanvasSaveState: value => f.states.push(value),
    setCanvasVersionItem: item => { f.items.push(item); args.canvasDisplayImage = item; dirty = true; },
    applyMergedCanvasImage() {}, attachCanvasVersionReference: async () => {}, attachReference: false,
    showToast: (...args) => f.toasts.push(args), t: key => key,
  };
  f.render = () => {
    let hook;
    for (let n = 0; n < 20; n++) {
      dirty = false; cursor = 0; effects = [];
      hook = module.exports.useCanvasRetouch(args);
      for (const effect of effects) effect();
      if (!dirty) return hook;
    }
    assert.fail('hook did not settle');
  };
  return f;
}

test('actual Apply records MediaPipe provenance and a saved/reopened baked image starts neutral', async () => {
  const f = fixture(bake);
  let hook = f.render();
  assert.equal(hook.neutral, true);
  hook.setRecipe(recipe => ({ ...recipe, color: { ...recipe.color, exposure: 1 } }));
  hook = f.render();
  assert.equal(hook.neutral, false);
  await hook.apply();
  assert.equal(f.saves[0].retouchBake.detector.version, mediapipe.version);
  assert.equal(f.rendered[0].color.exposure, 1);
  hook = f.render();
  assert.equal(hook.neutral, true, 'the old correction must not be rendered over baked pixels');
  assert.equal(hook.recipe.color.exposure, 0);
  const fresh = fixture(f.items[0].retouchBake).render();
  assert.equal(fresh.neutral, true);
  assert.ok(f.states.includes('saved'));
});

test('a rejected Apply retains edits and never shows saved/success', async () => {
  const f = fixture(bake, true);
  f.render().setRecipe(recipe => ({ ...recipe, color: { ...recipe.color, exposure: 1 } }));
  await f.render().apply();
  assert.equal(f.render().recipe.color.exposure, 1);
  assert.deepEqual(f.states, ['saving', 'idle']);
  assert.deepEqual(f.items, []);
  assert.deepEqual(f.toasts, [['canvas.retouch.failed', true]]);
});

test('a photo baked by the retired detector still opens and detects', () => {
  const f = fixture({ ...bake, detector: { backend: 'ig194', version: 'ig194-v4-mixside-tile2-v1', topology: 'ig194-v1' } });
  const hook = f.render();
  hook.setTab('portrait');
  assert.equal(f.render().neutral, true);
  assert.equal(f.detections.at(-1).open, true);
});

test('actual Apply hook uses the real client and route, then PNG and sidecar are independently read back', async () => {
  const express = (await import('express')).default;
  const { registerCanvasVersionRoutes } = await import('../routes/canvasVersions.ts');
  const { createCanvasVersion } = await import('../ui/src/lib/api-canvas.ts');
  const root = await mkdtemp(join(tmpdir(), 'retouch-apply-readback-'));
  const app = express();
  registerCanvasVersionRoutes(app, { config: { storage: { generatedDir: root }, limits: { canvasVersionMaxBytes: 1024 * 1024 } }, packageVersion: 'fixture' });
  const server = createServer(app), listening = once(server, 'listening');
  server.listen(0, '127.0.0.1'); await listening;
  const base = `http://127.0.0.1:${server.address().port}`;
  const nativeFetch = globalThis.fetch;
  const fetchStub = mock.method(globalThis, 'fetch', (input, init) => nativeFetch(new URL(input, base), init));
  try {
    const f = fixture(bake, false, createCanvasVersion);
    const pixels = Buffer.from([40, 60, 80, 255]);
    const png = await sharp(pixels, { raw: { width: 1, height: 1, channels: 4 } }).png().toBuffer();
    f.png = new Blob([png]);
    f.render().setRecipe(recipe => ({ ...recipe, color: { ...recipe.color, exposure: 1 } }));
    await f.render().apply();
    assert.deepEqual(f.states, ['saving', 'saved']);
    const saved = f.items[0];
    const path = join(root, saved.filename);
    const sidecar = JSON.parse(await readFile(`${path}.json`, 'utf8'));
    assert.deepEqual(sidecar.retouchBake, bake);
    assert.deepEqual(await sharp(path).ensureAlpha().raw().toBuffer(), pixels);
    assert.equal(f.render().neutral, true);
    const evidence = join(process.cwd(), 'output/sidecar-detector-20261025');
    await mkdir(evidence, { recursive: true });
    await copyFile(path, join(evidence, 'hook-apply.png'));
    await copyFile(`${path}.json`, join(evidence, 'hook-apply.png.json'));
  } finally {
    fetchStub.mock.restore();
    const closed = once(server, 'close'); server.close(); await closed;
  }
});
