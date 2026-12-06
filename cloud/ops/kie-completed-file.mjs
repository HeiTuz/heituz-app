#!/usr/bin/env node
// KIE 완료 파일 전용 수집기. Oracle VM의 인증된 heituz-cloud 컨테이너 안에서만 실행한다.
// 사용: docker exec -i heituz-cloud node /data/kie-completed/file.mjs
// stdin: {"taskId": "<32hex>", "grant": "<R2 서명 URL>"}
// 성공 시 검증된 이미지 원본 바이트를 stdout에 그대로 쓴다. 로그와 오류 메시지에는 URL을 쓰지 않는다.
// 테넌트 식별자는 버킷 호스트 해시에 포함되며, origin 일치로 그 한 곳만 허용한다.

import { pathToFileURL } from 'node:url';

const KIE_BUCKET_ORIGIN = 'https://tempfile.1f6c22e0a6980b81e6d5c6c5f89b1984.r2.cloudflarestorage.com';
// 공식 발급 유효기간은 20분이며, 시계 오차와 미래 발급을 제한한다.
const SIGV4_EXPIRES_LIMIT_S = 1200;
const MAX_GRANT_AGE_SKEW_MS = 60_000;
const MAX_GRANT_FUTURE_MS = 300_000;
const FETCH_TIMEOUT_MS = 60_000;
const MAX_INPUT_BYTES = 64 * 1024;
const CLOUD_DIST_DIR = process.env.IMGGEN2_CLOUD_DIST_DIR?.trim() || '/app/dist/cloud';
const SIGV4_FIELDS = ['Algorithm', 'SignedHeaders', 'Signature', 'Credential', 'Date', 'Expires'];

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function coded(code) {
  return Object.assign(new Error(code), { code });
}

export function validateTaskId(value) {
  if (typeof value !== 'string' || !/^[0-9a-f]{32}$/.test(value)) throw coded('KIE_INPUT_INVALID');
}

/** 서명 형식과 유효기간을 검사한다. R2가 실제 서명의 진위를 확인한다. */
export function validateGrant(rawGrant, nowMs = Date.now()) {
  if (typeof rawGrant !== 'string' || rawGrant.length === 0 || rawGrant.length > 8192) {
    throw coded('KIE_GRANT_ORIGIN_REFUSED');
  }
  let url;
  try { url = new URL(rawGrant); } catch { throw coded('KIE_GRANT_ORIGIN_REFUSED'); }
  if (url.protocol !== 'https:' || url.origin !== KIE_BUCKET_ORIGIN || url.username || url.password || url.hash || url.pathname === '/') {
    throw coded('KIE_GRANT_ORIGIN_REFUSED');
  }
  checkSigV4(url.searchParams, nowMs);
  return url;
}

function checkSigV4(params, nowMs) {
  if (SIGV4_FIELDS.some(field => params.getAll('X-Amz-' + field).length !== 1)
    || params.get('X-Amz-Algorithm') !== 'AWS4-HMAC-SHA256'
    || params.get('X-Amz-SignedHeaders') !== 'host') throw coded('KIE_GRANT_SIGNATURE_INVALID');
  if (!/^[0-9a-f]{64}$/.test(params.get('X-Amz-Signature') ?? '')) throw coded('KIE_GRANT_SIGNATURE_INVALID');
  const credentialParts = (params.get('X-Amz-Credential') ?? '').split('/');
  if (credentialParts.length !== 5 || !/^[a-z0-9]+$/i.test(credentialParts[0]) || !/^[a-z0-9-]+$/.test(credentialParts[2])
    || credentialParts[3] !== 's3' || credentialParts[4] !== 'aws4_request') {
    throw coded('KIE_GRANT_SIGNATURE_INVALID');
  }
  const amzDate = params.get('X-Amz-Date') ?? '';
  const amzTime = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(amzDate);
  if (!amzTime) throw coded('KIE_GRANT_SIGNATURE_INVALID');
  const isoDate = `${amzTime[1]}-${amzTime[2]}-${amzTime[3]}T${amzTime[4]}:${amzTime[5]}:${amzTime[6]}.000Z`;
  const signedAt = Date.parse(isoDate);
  const expires = params.get('X-Amz-Expires') ?? '';
  const expiresS = Number(expires);
  if (!/^[1-9]\d{0,3}$/.test(expires) || expiresS > SIGV4_EXPIRES_LIMIT_S) {
    throw coded('KIE_GRANT_SIGNATURE_INVALID');
  }
  if (credentialParts[1] !== amzDate.slice(0, 8) || !Number.isFinite(signedAt)
    || new Date(signedAt).toISOString() !== isoDate || signedAt - nowMs > MAX_GRANT_FUTURE_MS) {
    throw coded('KIE_GRANT_SIGNATURE_INVALID');
  }
  if (nowMs > signedAt + expiresS * 1000 + MAX_GRANT_AGE_SKEW_MS) throw coded('KIE_GRANT_EXPIRED');
}

/** 이미지 형식을 원본 바이트 매직으로 판정한다. 응답 헤더 문자열은 근거로 쓰지 않는다. */
export function sniffImageMime(buffer) {
  if (buffer.length >= PNG_MAGIC.length && buffer.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) return 'image/png';
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString('latin1') === 'RIFF'
    && buffer.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

async function loadImageLib() {
  try {
    const [pinned, policy, bounded] = await Promise.all([
      import(CLOUD_DIST_DIR + '/lib/pinnedHttpGet.js'),
      import(CLOUD_DIST_DIR + '/lib/grokImageDownloadPolicy.js'),
      import(CLOUD_DIST_DIR + '/lib/boundedBody.js'),
    ]);
    return {
      pinnedHttpGet: pinned.pinnedHttpGet,
      readPinnedBody: pinned.readPinnedBody,
      resolvePublicDownloadTarget: policy.resolvePublicDownloadTarget,
      maxBytes: bounded.MAX_IMAGE_BODY_BYTES,
    };
  } catch { throw coded('KIE_IMAGE_LIB_MISSING'); }
}

async function fetchVerifiedImage(url) {
  const lib = await loadImageLib();
  const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  // 운영 이미지의 기존 검증: https 강제, 공개 주소 DNS 고정, 단일 hop GET(리디렉션 추적 없음).
  const target = await lib.resolvePublicDownloadTarget(url, signal);
  const response = await lib.pinnedHttpGet(target, signal);
  try {
    if (response.status >= 300 && response.status < 400) throw coded('KIE_FILE_REDIRECT_REFUSED');
    if (response.status !== 200) throw coded('KIE_FILE_FETCH_FAILED');
    const buffer = await lib.readPinnedBody(response, lib.maxBytes);
    if (buffer.length === 0) throw coded('KIE_FILE_EMPTY');
    if (sniffImageMime(buffer) === null) throw coded('KIE_FILE_NOT_IMAGE');
    return buffer;
  } finally { response.cancel(); }
}

function readStdin(input) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    input.on('data', chunk => {
      total += chunk.length;
      if (total > MAX_INPUT_BYTES) {
        input.destroy();
        reject(coded('KIE_INPUT_INVALID'));
        return;
      }
      chunks.push(chunk);
    });
    input.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    input.on('error', () => reject(coded('KIE_INPUT_INVALID')));
  });
}

async function runOnce(io, input = process.stdin, nowMs = Date.now()) {
  let payload;
  try { payload = JSON.parse(await readStdin(input)); } catch { throw coded('KIE_INPUT_INVALID'); }
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) throw coded('KIE_INPUT_INVALID');
  const keys = Object.keys(payload).sort();
  if (keys.length !== 2 || keys[0] !== 'grant' || keys[1] !== 'taskId') throw coded('KIE_INPUT_INVALID');
  validateTaskId(payload.taskId);
  const url = validateGrant(payload.grant, nowMs);
  io.stdout.write(await fetchVerifiedImage(url));
}

/** 진입 경계: 오류는 고정 코드 한 줄만 내보낸다. URL·쿼리 값은 절대 기록하지 않는다. */
export function main(io, input = process.stdin) {
  return runOnce(io, input).catch(error => {
    const code = typeof error?.code === 'string' && error.code.startsWith('KIE_')
      ? error.code : 'KIE_FILE_FETCH_FAILED';
    io.stderr.write(code + '\n');
    return code === 'KIE_INPUT_INVALID' ? 2 : 1;
  });
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  process.exitCode = await main({ stdout: process.stdout, stderr: process.stderr }) ?? 0;
}
