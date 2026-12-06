import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { executionTestProcess } from './_executionTestProcess.ts';
import { openRouteHarness } from './_executionRouteHarness.ts';
import { imagesJson } from './_oauthNativeFixture.ts';

if (executionTestProcess(import.meta.url)) test('existing node externalSrc uses the original local result and preserves it after a mock edit', async () => {
  const harness = await openRouteHarness();
  const original = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'red' } }).jpeg().toBuffer();
  const output = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'blue' } }).png().toBuffer();
  try {
    await harness.run('node', { upstream: async call => {
      assert.equal(new URL(call.url).pathname, '/v1/images/edits');
      assert.ok(call.raw);
      const form = await new Request(call.url, { method: 'POST', headers: call.headers, body: new Blob([Buffer.from(call.raw)]) }).formData();
      const image = form.get('image') as File;
      assert.ok(image && typeof image.arrayBuffer === 'function');
      const pixel = await sharp(Buffer.from(await image.arrayBuffer())).resize(1, 1).removeAlpha().raw().toBuffer();
      assert.ok(pixel[0] > 200 && pixel[2] < 40, 'the original red source must be passed, not the blue result');
      return imagesJson(output.toString('base64'));
    } }, async fixture => {
      const source = join(fixture.generatedDir, 'original.jpg');
      await writeFile(source, original);
      const response = await fixture.post({ provider: 'oauth', model: 'gpt-6-luna', prompt: 'Explicit edit instruction',
        mode: 'direct', parentNodeId: null, externalSrc: 'original.jpg', quality: 'medium', size: '1024x1024', format: 'png' });
      assert.equal(response.status, 200);
      await fixture.waitSettled();
      assert.equal(fixture.calls.length, 1);
      assert.deepEqual(await readFile(source), original);
      assert.ok((await readdir(fixture.generatedDir)).some(filename => filename !== 'original.jpg' && filename.endsWith('.png')));
    });
  } finally { await harness.close(); }
});
