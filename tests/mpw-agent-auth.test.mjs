import test from 'node:test';
import assert from 'node:assert/strict';
import { withJobTrackingUi } from './_jobTrackingUiFixture.ts';
import en from '../ui/src/i18n/en.json' with { type: 'json' };

test('MPW enable requires a verified text agent AND a supported reasoning model', async () => {
  await withJobTrackingUi(async f => {
    const mpw = f.runtime.useMpwStore;
    mpw.setState({ enabled: false, engine: 'codex', models: { codex: 'fake-text', claude: '', grok: '' },
      modelOptions: { codex: [], claude: [], grok: [] }, connected: { codex: false, claude: false, grok: false } });
    mpw.getState().configure({ enabled: true });
    assert.equal(mpw.getState().enabled, false);
    assert.equal(mpw.getState().error, en.mpw.errors.configure);
    mpw.setState({ connected: { codex: true, claude: false, grok: false } });
    mpw.getState().configure({ enabled: true });
    assert.equal(mpw.getState().enabled, false);
    mpw.setState({ modelOptions: { codex: ['fake-text'], claude: [], grok: [] } });
    mpw.getState().configure({ enabled: true });
    assert.equal(mpw.getState().enabled, true);
    mpw.getState().configure({ engine: 'claude' });
    assert.equal(mpw.getState().engine, 'codex');
    assert.equal(f.requests.filter(r => r.method === 'POST').length, 0);
  });
});

test('connection loss preserves MPW intent and blocks execution instead of passing raw text', async () => {
  await withJobTrackingUi(async f => {
    const mpw = f.runtime.useMpwStore, app = f.runtime.useAppStore;
    app.setState({ prompt: 'Private raw request', insertedPrompts: [], referenceImages: [], provider: 'oauth', showToast() {} });
    mpw.setState({ enabled: true, engine: 'codex', models: { codex: 'fake-text', claude: '', grok: '' } });
    f.route('GET', '/api/mpw/status', () => Response.json({ connected: { codex: false, claude: false, grok: false } }));
    const result = await f.runtime.prepareClassicPrompt(app.getState(), app.setState, app.getState);
    assert.equal(result, null);
    assert.equal(mpw.getState().enabled, true);
    assert.equal(app.getState().prompt, 'Private raw request');
    assert.equal(f.requests.filter(r => r.method === 'POST').length, 0);
    mpw.getState().configure({ enabled: false });
    assert.equal(mpw.getState().enabled, false);
  });
});


test('authenticated native agents cannot mark an echoed input as enhanced', async () => {
  const { MpwService } = await import('../lib/mpw/service.ts');
  for (const engine of ['codex', 'claude', 'grok']) {
    const service = new MpwService({ [engine]: { isReady: async () => true, enhance: async () => ({ finalPrompt: 'A BLUE MUG!!!' }) } });
    await assert.rejects(service.prepare('A blue mug', true, { engine, model: 'test' }));
  }
});
