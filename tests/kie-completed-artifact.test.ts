import test from 'node:test';
import assert from 'node:assert/strict';
import { kieImagePort, KIE_RECORD_INFO } from '../lib/cloud/kieImagePort.ts';
import { readOracleKieGrant } from '../lib/cloud/kieCompletedArtifact.ts';

const id = 'a'.repeat(32);
const ref = { requestId: id, statusUrl: KIE_RECORD_INFO + id, responseUrl: KIE_RECORD_INFO + id, cancelUrl: '', endpointId: 'seedream' };
const signal = new AbortController().signal;
const image = 'https://tempfile.aiquickdraw.com/path/image.png';
function fixture(state = 'success', taskId = id, resultUrl = image, grantReply = () => Response.json({ code: 200, data: 'issued-read-grant' })) {
  const calls: string[] = [];
  const bytes = new Uint8Array([1, 2, 3]);
  const port = kieImagePort({
    apiKey: 'test-token',
    fetch: async (url, init) => {
      calls.push(String(url));
      if (url === ref.statusUrl) return Response.json({ code: 200, data: { state, taskId,
        creditsConsumed: 3, resultJson: JSON.stringify({ resultUrls: [resultUrl] }) } });
      assert.equal(url, 'https://api.kie.ai/api/v1/common/download-url');
      assert.deepEqual(JSON.parse(String(init?.body)), { url: image });
      assert.equal(init?.redirect, 'error');
      return grantReply();
    },
    readGrant: async (tid, grant) => {
      assert.equal(tid, id); assert.equal(grant, 'issued-read-grant');
      return { bytes, contentType: 'image/png' };
    },
    download: async () => { throw Error('unexpected ordinary download'); },
  });
  return { port, calls, bytes };
}

test('completed receipt binds the file read to the authenticated task result', async () => {
  const { port, calls, bytes } = fixture();
  const result = await port.result(ref, signal);
  assert.equal(calls.length, 1);
  assert.deepEqual((await result.images[0]!.readCompleted!(signal)).bytes, bytes);
  assert.equal(calls.length, 2);
});
test('a pending job, other task id, or unrelated result origin cannot mint a KIE grant', async () => {
  for (const f of [fixture('waiting'), fixture('success', 'b'.repeat(32)), fixture('success', id, 'https://example.com/image.png')]) {
    await assert.rejects(f.port.result(ref, signal));
    assert.deepEqual(f.calls, [ref.statusUrl]);
  }
});
test('collector rejects a grant from a different storage tenant before starting SSH', async () => {
  await assert.rejects(readOracleKieGrant(id, 'https://example.com/test?X-Amz-Signature=123', signal), /Invalid KIE/);
});
test('malformed grants and grant responses expose only the fixed error message', async () => {
  const { port } = fixture('success', id, image, () => new Response('synthetic-secret-not-json'));
  const result = await port.result(ref, signal);
  await assert.rejects(result.images[0]!.readCompleted!(signal), error =>
    error instanceof Error && error.message === 'KIE could not issue an artifact grant' && !('cause' in error));
  await assert.rejects(readOracleKieGrant(id, 'synthetic-secret-not-a-url', signal), error =>
    error instanceof Error && error.message === 'Invalid KIE artifact grant' && !('input' in error));
});
