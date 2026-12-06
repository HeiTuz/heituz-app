import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { withJobTrackingUi } from './_jobTrackingUiFixture.ts';
import { loadRealStorePage } from './_realStorePage.ts';

test('an account model pick migrates options and restores both lane and model with one undo', async () => {
  await withJobTrackingUi(async ({ runtime, requests }) => {
    const store = runtime.useAppStore;
    store.setState({
      provider: 'oauth', imageModel: 'gpt-6.1-sol',
      graphNodes: [{ id: 'account', type: 'imageNode', position: { x: 0, y: 0 }, data: {
        clientId: 'account', serverNodeId: null, parentServerNodeId: null, imageUrl: null, pendingRequestId: null,
        status: 'empty', prompt: '', provider: 'oauth', model: 'gpt-6-luna',
        workflowDraft: { version: 1, presetIds: [], insertedPrompts: [], promptMode: 'direct',
          requestOptions: { quality: 'high', format: 'png' } },
      } }],
      graphEdges: [], graphHistoryPast: [], graphHistoryFuture: [],
    });
    const changes = runtime.changeNodeModel('account', 'grok-imagine-image-2.0', 'grok');
    const changed = store.getState().graphNodes[0]!.data;
    assert.equal(changed.provider, 'grok');
    assert.equal(changed.model, 'grok-imagine-image-2.0');
    assert.equal(changed.workflowDraft?.requestOptions?.quality, 'high');
    assert.equal(Object.hasOwn(changed.workflowDraft?.requestOptions ?? {}, 'format'), false);
    assert.deepEqual(changes, [{ field: 'format', from: 'png', to: null }]);
    assert.equal(store.getState().graphHistoryPast.length, 1);
    assert.equal(store.getState().undoGraph(), true);
    const restored = store.getState().graphNodes[0]!.data;
    assert.equal(restored.provider, 'oauth');
    assert.equal(restored.model, 'gpt-6-luna');
    assert.equal(restored.workflowDraft?.requestOptions?.quality, 'high');
    assert.equal(requests.length, 0);
  });
});

test('a Grok account node can pick the OAuth default without changing generation defaults', async () => {
  await withJobTrackingUi(async ({ runtime }) => {
    const store = runtime.useAppStore;
    store.setState({
      provider: 'grok', imageModel: 'grok-imagine-image-2.0',
      graphNodes: [{ id: 'account', type: 'imageNode', position: { x: 0, y: 0 }, data: {
        clientId: 'account', serverNodeId: null, parentServerNodeId: null, imageUrl: null, pendingRequestId: null,
        status: 'empty', prompt: '', provider: 'grok', model: 'grok-imagine-image-2.0',
      } }], graphEdges: [], graphHistoryPast: [], graphHistoryFuture: [],
    });
    runtime.changeNodeModel('account', 'gpt-6.1-sol', 'oauth');
    assert.equal(store.getState().graphNodes[0]!.data.provider, 'oauth');
    assert.equal(store.getState().graphNodes[0]!.data.model, 'gpt-6.1-sol');
    assert.equal(store.getState().provider, 'grok');
    assert.equal(store.getState().imageModel, 'grok-imagine-image-2.0');
  });
});

interface ModelPage { render(provider: string, model: string | null, video?: boolean): string }

test('account image selects offer two runnable models', async () => {
  const page = await loadRealStorePage<ModelPage>(`
    import { createElement } from 'react';
    import { renderToStaticMarkup } from 'react-dom/server';
    import { ManagedNodeModel } from './ui/src/components/node-canvas/ManagedNodeModel';
    import { useAppStore } from './ui/src/store/useAppStore';
    export const render = (provider, model, video = false) => {
      Object.assign(useAppStore.getInitialState(), { locale: 'ko', provider, imageModel: 'gpt-6.1-sol' });
      return renderToStaticMarkup(createElement(ManagedNodeModel, { id: 'account', provider, model, video }));
    };
  `);
  for (const provider of ['oauth', 'grok']) {
    const html = page.render(provider, null);
    const values = [...html.matchAll(/<option value="([^"]*)"/g)].map((match) => match[1]);
    assert.deepEqual(values, ['', 'gpt-6.2-sol', 'grok-imagine-image-2.0']);
  }
  const video = page.render('grok', 'grok-imagine-video', true);
  assert.doesNotMatch(video, /value="gpt-6.2-sol"/);
  assert.match(page.render('fal', 'gpt-image-2-5-flare'), /data-testid="fal-fixed-model"/);
});

function supplierValues(value: unknown, path = ''): string[] {
  if (path === 'credits.consent') return [];
  if (typeof value === 'string') return /\bfal\b/i.test(value) ? [path] : [];
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, entry]) => supplierValues(entry, path ? `${path}.${key}` : key));
}

test('all four locale values are supplier-free outside consent except the existing test-protected development label', () => {
  const found = ['ko', 'en', 'zh-Hans', 'zh-Hant'].flatMap((locale) => {
    const dictionary: unknown = JSON.parse(readFileSync(new URL(`../ui/src/i18n/${locale}.json`, import.meta.url), 'utf8'));
    return supplierValues(dictionary).map((key) => `${locale}:${key}`);
  });
  assert.deepEqual(found, []);
});

test('shared result menus no longer offer the shelf save action', async () => {
  const page = await loadRealStorePage<{ actions(): string[] }>(`
    import { RESULT_ACTIONS } from './ui/src/lib/resultActions/catalog';
    export const actions = () => RESULT_ACTIONS.map(action => action.id as string);
  `);
  assert.equal(page.actions().includes('saveToAssets'), false);
});
