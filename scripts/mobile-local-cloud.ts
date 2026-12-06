// 이 진입점만 로컬 신원과 이미지 공급자를 설치한다. 운영 서버는 이 파일을 가져오지 않는다.
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { DEFAULT_PRESET_FEED_URL } from '../config.ts';
import { parsePresetFeed } from '../shared/preset/feedSchema.ts';
import { startCloud } from '../cloud/main.ts';
import { falCloudPricing } from '../cloud/quotes.ts';
import { buildDevelopmentPolicy } from '../lib/credits/developmentPolicy.ts';
import { BETA_CONSENT_VERSION } from '../shared/cloud/consent.ts';
import type { FalQueuePort } from '../lib/fal/types.ts';

const port = Number(process.argv[2] ?? 8231);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('로컬 포트 번호가 잘못되었습니다.');
const host = '127.0.0.1:' + port;
const origin = 'http://' + host;
const audience = 'heituz-simulator-local';
const nonceKid = 'ephemeral-local-key';
const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const base64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const useRealKie = process.env.HEITUZ_LOCAL_USE_REAL_KIE === '1';
const kieKey = process.env.IMGGEN2_CLOUD_KIE_KEY?.trim() ?? '';
if (useRealKie && !kieKey) throw new Error('실제 KIE AI 생성을 사용하려면 IMGGEN2_CLOUD_KIE_KEY 환경 변수가 필요합니다.');

function identity(nonce: string) {
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: 'https://accounts.google.com', aud: audience, sub: 'local-simulator', iat: now,
    exp: now + 120, email: 'simulator@example.invalid', email_verified: true, nonce };
  const signed = base64({ alg: 'RS256', kid: nonceKid }) + '.' + base64(claims);
  return { idToken: signed + '.' + sign('RSA-SHA256', Buffer.from(signed), keys.privateKey).toString('base64url'),
    version: BETA_CONSENT_VERSION, nonce };
}

type StyleEntry = { prompt: string; people?: number | null };

async function loadCatalog(path?: string, fetchFeed = false): Promise<Map<string, StyleEntry>> {
  if (path) {
    const parsed = parsePresetFeed(JSON.parse(readFileSync(path, 'utf8')));
    if (!parsed.ok) throw new Error('시험 스타일 피드를 읽지 못했습니다. ' + parsed.error);
    return new Map(parsed.feed.presets.map(preset => [preset.id, preset]));
  }
  if (!fetchFeed) return new Map();
  try {
    const response = await fetch(DEFAULT_PRESET_FEED_URL, { signal: AbortSignal.timeout(5_000) });
    if (!response.ok) {
      console.error(JSON.stringify({ code: 'LOCAL_FEED_FETCH_FAILED', status: response.status }));
      return new Map();
    }
    const parsed = parsePresetFeed(await response.json());
    if (!parsed.ok) {
      console.error(JSON.stringify({ code: 'LOCAL_FEED_PARSE_FAILED', error: parsed.error }));
      return new Map();
    }
    console.error(JSON.stringify({ code: 'LOCAL_FEED_LOADED', count: parsed.feed.presets.length }));
    return new Map(parsed.feed.presets.map(preset => [preset.id, preset]));
  } catch (error) {
    console.error(JSON.stringify({ code: 'LOCAL_FEED_FETCH_ERROR', message: error instanceof Error ? error.message : String(error) }));
    return new Map();
  }
}
const catalog = await loadCatalog(process.env.HEITUZ_LOCAL_STYLE_FEED, process.env.HEITUZ_LOCAL_FETCH_FEED === '1');
const firstDelay = Number(process.env.HEITUZ_LOCAL_FIRST_JOB_DELAY_MS ?? 0);
const bodyDelay = Number(process.env.HEITUZ_LOCAL_BODY_JOB_DELAY_MS ?? 0);
if (!Number.isFinite(bodyDelay) || bodyDelay < 0 || bodyDelay > 120_000) throw new Error('체형 시험 지연 시간이 잘못되었습니다.');
if (!Number.isFinite(firstDelay) || firstDelay < 0 || firstDelay > 120_000) throw new Error('시험 지연 시간이 잘못되었습니다.');

async function fixtureImage(refs: string[], prompt: string, sequence: number) {
  const sources = refs.map(ref => {
    if (!ref.startsWith('data:image/')) throw new Error('시험 입력 사진이 필요합니다.');
    return Buffer.from(ref.slice(ref.indexOf(',') + 1), 'base64');
  });
  if (!sources[0]) throw new Error('시험 입력 사진이 필요합니다.');
  if (!prompt.startsWith('Create a 16:9 reference sheet')) return sharp(sources[0]).rotate().flop().tint('#5098ac').png().toBuffer();
  const width = Math.floor(768 / sources.length);
  const panels = await Promise.all(sources.map(async (source, i) => ({
    input: await sharp(source).rotate().resize(width, 432, { fit: 'contain', background: '#555555' }).png().toBuffer(),
    top: 0, left: i * width,
  })));
  return sharp({create: {width: 768, height: 440, channels: 3, background: {r: 40+(sequence*31)%170, g: 90, b: 105}}})
    .composite(panels).png({palette: true}).toBuffer();
}

// 최소 유효 MP4: ftyp 박스 하나. 외부 호출 없이 영상 결과 경로를 시험한다.
const fixtureMp4 = () => Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypmp42', 'ascii'), Buffer.alloc(4), Buffer.from('mp42isom', 'ascii')]).subarray(0, 24);

function imageFixture(): FalQueuePort {
  const videos = new Set<string>();
  const images = new Map<string, Buffer>();
  let sequence = 0;
  const availableAt = new Map<string, number>();
  return {
    async submit({ endpointId, payload }) {
      const { image_urls, prompt } = payload as {image_urls: string[]; prompt: string};
      const id = randomUUID(), url = origin + '/fixture-image/' + id;
      const serial = ++sequence;
      const isVideo = endpointId === 'grok-imagine/image-to-video';
      if (isVideo) videos.add(id);
      images.set(id, isVideo ? fixtureMp4() : await fixtureImage(image_urls, prompt, serial));
      availableAt.set(id, Date.now() + (serial === 1 ? firstDelay : prompt.startsWith('Create a 16:9 character sheet') ? bodyDelay : 0));
      return { endpointId, requestId: id, responseUrl: url, statusUrl: url, cancelUrl: url, urlsDerived: false };
    },
    async status(ref) { return { state: Date.now() < (availableAt.get(ref.requestId) ?? 0) ? 'IN_PROGRESS' : 'COMPLETED' }; },
    async result(ref) {
      return { images: [{ url: ref.responseUrl, contentType: videos.has(ref.requestId) ? 'video/mp4' : 'image/png' }], billableUnits: null };
    },
    async download(url) {
      const bytes = images.get(url.split('/').at(-1) ?? '');
      if (!bytes) throw new Error('시험 결과가 없습니다.');
      return { bytes, contentType: videos.has(url.split('/').at(-1) ?? '') ? 'video/mp4' : 'image/png' };
    },
    async cancel() { return { code: 'REJECTED', httpStatus: 501 }; },
  };
}

const dir = mkdtempSync(join(tmpdir(), 'heituz-mobile-cloud-'));
const cloud = await startCloud({
  IMGGEN2_CLOUD_HOST: '127.0.0.1', IMGGEN2_CLOUD_PORT: String(port), IMGGEN2_CLOUD_DB_PATH: join(dir, 'cloud.sqlite'),
  IMGGEN2_CLOUD_GOOGLE_CLIENT_ID: audience, IMGGEN2_CLOUD_REQUIRE_CONSENT: '1',
  IMGGEN2_CLOUD_FIRST_GRANT_CREDITS: '100', IMGGEN2_CLOUD_SWEEP_INTERVAL_MS: '300',
  ...(useRealKie ? { IMGGEN2_CLOUD_KIE_KEY: kieKey, IMGGEN2_CLOUD_CREDIT_SUPPLIER: 'kie-first' } : {}),
}, {
  resolveStylePrompt: id => catalog.get(id),
  ...(useRealKie ? {} : { falPort: imageFixture() }),
  pricing: falCloudPricing(buildDevelopmentPolicy()),
  oidcFetch: async (url) => {
    if (String(url) !== 'https://www.googleapis.com/oauth2/v3/certs') throw Error('로컬 시험에서 지원하지 않는 인증 요청');
    return Response.json({ keys: [{ ...keys.publicKey.export({ format: 'jwk' }), alg: 'RS256', use: 'sig', kid: nonceKid }] });
  },
  moderation: {
    async checkInput() { return { outcome: 'allow', minorRisk: false, scene: 'local-fixture' }; },
    async checkOutput() { return { outcome: 'allow', minorRisk: false, scene: 'local-fixture' }; },
  },
});
cloud.app.get('/__local/identity', (req, res) => {
  if (req.headers.host !== host || req.headers.origin) { res.sendStatus(403); return; }
  res.json(identity(typeof req.query.nonce === 'string' ? req.query.nonce : randomUUID()));
});
// 시험 앱이 계정 삭제 응답을 받기 전에 종료된 경우, 재가입 없이 삭제 완료를 확인한다.
cloud.app.get('/__local/account-status/:id', (req, res) => {
  if (req.headers.host !== host || req.headers.origin || !/^[\da-f-]{36}$/i.test(req.params.id)) { res.sendStatus(403); return; }
  res.json({ exists: cloud.store.idsByValue('identity', req.params.id).length > 0 });
});
console.log(JSON.stringify({
  url: origin,
  database: join(dir, 'cloud.sqlite'),
  externalCalls: useRealKie ? 'kie-real' : 'disabled',
  presets: catalog.size,
}));
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void cloud.close(); });
