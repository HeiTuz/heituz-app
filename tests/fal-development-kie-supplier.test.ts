import test from 'node:test';
import assert from 'node:assert/strict';
import { randomFillSync } from 'node:crypto';
import sharp from 'sharp';
import { config } from '../config.ts';
import { createTestRuntimeContext } from '../lib/runtimeContext.ts';
import { resolveFalPort, falConfigured, falModelRoutable } from '../lib/fal/runtime.ts';
import { buildFalRequest } from '../lib/fal/payload.ts';
import { KIE_RECORD_INFO } from '../lib/cloud/kieImagePort.ts';

const signal = () => new AbortController().signal;
const options = { startTimeoutSeconds: 300, lifecycleSeconds: 86400 };

/** Records every call and answers like KIE (upload, createTask, recordInfo). Never touches the network. */
function recorder() {
  const calls: { url: string; body: any }[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined });
    const body = url.includes('file-base64-upload') ? { code: 200, data: { downloadUrl: 'https://files.example.com/in.png' } }
      : url.endsWith('/createTask') ? { code: 200, data: { taskId: 'task-1' } } : { code: 200, data: { state: 'waiting' } };
    return new Response(JSON.stringify(body), { status: 200 });
  }) as unknown as typeof fetch;
  return { fn, calls };
}

async function setup(over: Parameters<typeof createTestRuntimeContext>[0] = {}) {
  const kie = recorder();
  const ctx = createTestRuntimeContext({ kieApiKey: 'kie-test-key', kieFetch: kie.fn, ...over });
  const request = (format: string, images: { b64: string }[] = []) => buildFalRequest({ model: 'seedream-5-5', size: 'fal:3:4:1.5K', quality: 'medium', format,
    prompt: 'fashion lookbook fixture', images, referenceMaxB64Bytes: 4 * 1024 * 1024, maxBodyBytes: config.fal.maxBodyBytes });
  return { kie, ctx, request };
}
const submit = (port: ReturnType<typeof resolveFalPort>, plan: { endpointId: string; payload: unknown }) => port.submit({ ...plan, options, signal: signal(), attemptId: 'attempt-1' });

test('development, signed out, KIE key: a text-only seedream-5-5 request goes to KIE', async () => {
  const s = await setup();
  const ack = await submit(resolveFalPort(s.ctx), await s.request('png'));
  assert.ok(ack.statusUrl.startsWith(KIE_RECORD_INFO));
  assert.equal(s.kie.calls.find(c => c.url.endsWith('/createTask'))!.body.model, 'seedream/5-5-text-to-image');
});

test('a reference over the cloud limit is shrunk so the request still goes to KIE', async () => {
  const s = await setup();
  const raw = Buffer.alloc(900 * 900 * 3); randomFillSync(raw);
  const png = (await sharp(raw, { raw: { width: 900, height: 900, channels: 3 } }).png().toBuffer()).toString('base64');
  assert.ok(png.length > 1_000_000);
  const plan = await s.request('png', [{ b64: png }]);
  await submit(resolveFalPort(s.ctx), plan);
  assert.equal(s.kie.calls.filter(c => c.url.includes('file-base64-upload')).length, 1);
  assert.equal(s.kie.calls.find(c => c.url.endsWith('/createTask'))!.body.model, 'seedream/5-5-image-to-image');
});

test('a request KIE cannot take (jpeg) is refused before anything is sent', async () => {
  const s = await setup();
  await assert.rejects(submit(resolveFalPort(s.ctx), await s.request('jpeg')), (e: any) => e.code === 'FAL_INPUT_UNSUPPORTED' && e.outcome === 'failed');
  assert.equal(s.kie.calls.length, 0);
});

test('a fal-shaped ref is parked as unknown without a call', async () => {
  const s = await setup();
  const ref = { statusUrl: 'https://queue.fal.run/fal-ai/x/requests/1/status', responseUrl: 'https://queue.fal.run/fal-ai/x/requests/1', cancelUrl: 'https://queue.fal.run/fal-ai/x/requests/1/cancel' } as Parameters<ReturnType<typeof resolveFalPort>['status']>[0];
  await assert.rejects(resolveFalPort(s.ctx).status(ref, signal()), (e: any) => e.code === 'FAL_LOOKUP_UNAVAILABLE' && e.outcome === 'unknown');
  assert.equal(s.kie.calls.length, 0);
});

test('falConfigured: a KIE key opens a development build; a signed-out product build stays closed', () => {
  assert.equal(falConfigured(createTestRuntimeContext({ kieApiKey: 'kie-test-key' })), true);
  assert.equal(falConfigured(createTestRuntimeContext({ distribution: 'product', kieApiKey: 'kie-test-key' })), false);
});

test('falModelRoutable: only seedream-5-5, the model KIE takes', () => {
  assert.equal(falModelRoutable('seedream-5-5'), true);
  assert.equal(falModelRoutable('gpt-image-2-6-flare'), false);
});

test('status of a KIE ack is asked of KIE', async () => {
  const s = await setup();
  const port = resolveFalPort(s.ctx);
  const ack = await submit(port, await s.request('png'));
  const before = s.kie.calls.length;
  await port.status(ack, signal());
  assert.ok(s.kie.calls.length > before && s.kie.calls.at(-1)!.url.startsWith(KIE_RECORD_INFO));
});

test('a product build never reaches either supplier', async () => {
  const s = await setup({ distribution: 'product' });
  assert.throws(() => resolveFalPort(s.ctx), (e: any) => e.code === 'PRODUCT_CREDIT_UNAVAILABLE');
  assert.equal(s.kie.calls.length, 0);
});
