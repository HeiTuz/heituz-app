import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { validateGrant, validateTaskId, sniffImageMime } from '../cloud/ops/kie-completed-file.mjs';

const ORIGIN = 'https://tempfile.1f6c22e0a6980b81e6d5c6c5f89b1984.r2.cloudflarestorage.com';

/** 테스트 전용 합성 grant다. 값은 모두 가짜이며 실제 발급값을 담지 않는다. */
function sigv4Grant(overrides: Record<string, string> = {}, dateMs = Date.now()) {
  const date = new Date(dateMs).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const params = new URLSearchParams({
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': 'AKIAEXAMPLE/' + date.slice(0, 8) + '/auto/s3/aws4_request',
    'X-Amz-Date': date,
    'X-Amz-Expires': '1200',
    'X-Amz-SignedHeaders': 'host',
    'X-Amz-Signature': 'a'.repeat(64),
  });
  for (const [key, value] of Object.entries<string>(overrides)) {
    if (value === '') params.delete(key);
    else params.set(key, value);
  }
  return ORIGIN + '/kie/task/result.png?' + params.toString();
}

test('taskId는 32자 소문자 hex만 받는다', () => {
  assert.equal(validateTaskId('0'.repeat(32)), undefined);
  for (const bad of ['0'.repeat(31), '0'.repeat(33), 'F'.repeat(32), 'g'.repeat(32), 'a-b'.repeat(8)]) {
    assert.throws(() => validateTaskId(bad), /KIE_INPUT_INVALID/);
  }
});

test('고정 origin의 SigV4 grant만 받는다', () => {
  const url = validateGrant(sigv4Grant());
  assert.equal(url.origin, ORIGIN);
});

test('origin·scheme·userinfo이 다른 grant은 거절한다', () => {
  const swapped = sigv4Grant().replace('1f6c22e0a6980b81e6d5c6c5f89b1984', '0000000000000000000000000000000');
  const http = sigv4Grant().replace('https://', 'http://');
  const userinfo = sigv4Grant().replace('https://', 'https://evil.invalid@');
  for (const bad of ['not-a-url', '', swapped, http, userinfo, 'blob:' + sigv4Grant(), sigv4Grant() + '#fragment']) {
    assert.throws(() => validateGrant(bad), /KIE_GRANT_ORIGIN_REFUSED/);
  }
});

test('SigV4 필드 검사는 알고리즘·날짜·만료·서명·자격 증명 스코프를 본다', () => {
  const now = Date.UTC(2026, 10, 29, 12);
  const day = (offsetMs: number) => sigv4Grant({}, now + offsetMs);
  assert.throws(() => validateGrant(sigv4Grant({ 'X-Amz-Algorithm': 'AWS4-HMAC-SHA1' })), /KIE_GRANT_SIGNATURE_INVALID/);
  assert.throws(() => validateGrant(sigv4Grant({ 'X-Amz-SignedHeaders': 'content-type' })), /KIE_GRANT_SIGNATURE_INVALID/);
  assert.throws(() => validateGrant(sigv4Grant() + '&X-Amz-Expires=1'), /KIE_GRANT_SIGNATURE_INVALID/);
  assert.throws(() => validateGrant(sigv4Grant({ 'X-Amz-Signature': 'a'.repeat(63) })), /KIE_GRANT_SIGNATURE_INVALID/);
  assert.throws(() => validateGrant(sigv4Grant({ 'X-Amz-Credential': 'AKIAEXAMPLE/20261128/auto/s3/aws4_request' }, now), now), /KIE_GRANT_SIGNATURE_INVALID/);
  assert.throws(() => validateGrant(sigv4Grant({ 'X-Amz-Credential': 'AKIAEXAMPLE/20261129/auto/sts/aws4_request' })), /KIE_GRANT_SIGNATURE_INVALID/);
  assert.throws(() => validateGrant(sigv4Grant({ 'X-Amz-Date': '20261129T000000Z' })), /KIE_GRANT_SIGNATURE_INVALID/);
  assert.throws(() => validateGrant(sigv4Grant({ 'X-Amz-Expires': '1800' })), /KIE_GRANT_SIGNATURE_INVALID/);
  assert.throws(() => validateGrant(sigv4Grant({ 'X-Amz-Expires': '1e3' })), /KIE_GRANT_SIGNATURE_INVALID/);
  assert.throws(() => validateGrant(sigv4Grant({ 'X-Amz-Expires': '' })), /KIE_GRANT_SIGNATURE_INVALID/);
  assert.throws(() => validateGrant(sigv4Grant({ 'X-Amz-Signature': '' })), /KIE_GRANT_SIGNATURE_INVALID/);
  assert.throws(() => validateGrant(sigv4Grant({ 'X-Amz-Credential': '' })), /KIE_GRANT_SIGNATURE_INVALID/);
  assert.throws(() => validateGrant(day(6 * 60_000), now), /KIE_GRANT_SIGNATURE_INVALID/);
  assert.throws(() => validateGrant(day(-22 * 60_000), now), /KIE_GRANT_EXPIRED/);
});

test('이미지 형식 판정은 매직 바이트를 근거로 한다', () => {
  assert.equal(sniffImageMime(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])), 'image/png');
  assert.equal(sniffImageMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
  assert.equal(sniffImageMime(Buffer.from('RIFF0000WEBVP', 'latin1')), null);
  assert.equal(sniffImageMime(Buffer.from('RIFF....WEBP', 'latin1')), 'image/webp');
  assert.equal(sniffImageMime(Buffer.from('<html>')), null);
  assert.equal(sniffImageMime(Buffer.alloc(0)), null);
});

test('진입점은 고정 코드만 내보내고 URL·쿼리 값을 기록하지 않는다', () => {
  const grant = sigv4Grant({}, Date.now() - 22 * 60_000);
  const run = spawnSync(process.execPath, ['cloud/ops/kie-completed-file.mjs'], {
    cwd: new URL('..', import.meta.url).pathname,
    input: JSON.stringify({ taskId: 'a'.repeat(32), grant }),
    encoding: 'utf8',
    timeout: 30_000,
  });
  assert.equal(run.status, 1);
  assert.equal(run.stderr, 'KIE_GRANT_EXPIRED\n');
  assert.equal(run.stdout, '');
  for (const output of [run.stdout, run.stderr]) {
    assert.ok(!output.includes('tempfile.'), '로그에 버킷 호스트가 노출되지 않는다');
    assert.ok(!output.includes('X-Amz'), '로그에 SigV4 쿼리 값이 노출되지 않는다');
  }
});

test('입력 계약 위반은 형태 검사에서 잡는다', () => {
  const run = spawnSync(process.execPath, ['cloud/ops/kie-completed-file.mjs'], {
    cwd: new URL('..', import.meta.url).pathname,
    input: JSON.stringify({ taskId: 'a'.repeat(32), grant: sigv4Grant(), extra: 1 }),
    encoding: 'utf8',
    timeout: 30_000,
  });
  assert.equal(run.status, 2);
  assert.equal(run.stderr, 'KIE_INPUT_INVALID\n');
});

test('Cloud 배포 구조에서 공통 lib 모듈을 불러와 원본 바이트를 전송한다', async t => {
  const dist = await mkdtemp(join(tmpdir(), 'kie-cloud-dist-'));
  t.after(() => rm(dist, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const lib = join(dist, 'lib');
  await mkdir(lib);
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00];
  await Promise.all([
    writeFile(join(dist, 'package.json'), '{"type":"module"}'),
    writeFile(join(lib, 'grokImageDownloadPolicy.js'), 'export const resolvePublicDownloadTarget = (url) => ({ url });'),
    writeFile(join(lib, 'pinnedHttpGet.js'), `
      export const pinnedHttpGet = (target) => ({ status: target.url.protocol === 'https:' ? 200 : 403, cancel() {} });
      export const readPinnedBody = (_response, maxBytes) => maxBytes === 1024 ? Buffer.from(${JSON.stringify(png)}) : Buffer.alloc(0);
    `),
    writeFile(join(lib, 'boundedBody.js'), 'export const MAX_IMAGE_BODY_BYTES = 1024;'),
  ]);
  const run = spawnSync(process.execPath, ['cloud/ops/kie-completed-file.mjs'], {
    cwd: new URL('..', import.meta.url).pathname,
    env: { ...process.env, IMGGEN2_CLOUD_DIST_DIR: dist },
    input: JSON.stringify({ taskId: 'a'.repeat(32), grant: sigv4Grant() }),
    timeout: 30_000,
  });
  assert.equal(run.status, 0, run.stderr.toString());
  assert.deepEqual(run.stdout, Buffer.from(png));
  assert.equal(run.stderr.length, 0);
});
