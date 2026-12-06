import type test from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import sharp from 'sharp';
import { startCloud } from '../cloud/main.ts';
import { CloudClient } from '../lib/cloud/client.ts';
import { SegmentService } from '../lib/segments/service.ts';
import { registerSegmentRoutes } from '../routes/segments.ts';
import { listenCloud } from './_cloudFixtures.ts';
import { ellipseCrop, pngOf, texturedRgb } from './_segmentTexture.ts';
import type { CloudSegmentView, SegmentPort } from '../shared/cloud/segments.ts';

async function fixtureCloud(t: test.TestContext, port: SegmentPort, options: { disabled?: boolean; limit?: number; requireConsent?: boolean }) {
  const cloud = await startCloud({ IMGGEN2_CLOUD_DB_PATH: ':memory:', IMGGEN2_CLOUD_GOOGLE_CLIENT_ID: 'fake',
    IMGGEN2_CLOUD_PORT: '0', IMGGEN2_CLOUD_KIE_KEY: options.disabled ? '' : 'fake',
    IMGGEN2_CLOUD_CREDIT_BETA_ACCOUNTS: 'someone-else@example.com',
    IMGGEN2_CLOUD_SEGMENT_HOURLY_LIMIT: String(options.limit ?? 30), IMGGEN2_CLOUD_REQUIRE_CONSENT: options.requireConsent ? '1' : '0' }, { segmentPort: port });
  t.after(() => cloud.close());
  const address = cloud.server.address();
  if (!address || typeof address === 'string') throw Error('missing loopback');
  const base = `http://127.0.0.1:${address.port}`, token = 'fixture-token';
  cloud.store.put('device-session', createHash('sha256').update(token).digest('base64url'),
    { accountId: 'fixture-account', expiresAt: Date.now() + 60_000 });
  const cloudPost = async () => {
    const response = await fetch(base + '/v1/segments', { method: 'POST', headers: {
      authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ image: 'data:image/jpeg;base64,/9j/2Q==' }) });
    return { status: response.status, body: await response.json() as CloudSegmentView };
  };
  return { cloud, base, token, cloudPost, client: new CloudClient(base, () => token) };
}
export async function segmentFixture(t: test.TestContext, options: {
  disabled?: boolean; signedOut?: boolean; failure?: boolean; partial?: boolean; limit?: number; requireConsent?: boolean;
  /** A textured original, and cut-outs the fake service cuts out of the frame it receives (so their positions are known). */
  textured?: boolean;
  /** EXIF orientation of a textured original (6 turns a 1800x900 picture into 900x1800). */
  orientation?: number;
  /** Records the manifest writes of a position search (the test may hold them back). */
  writeManifest?: (path: string, data: unknown) => Promise<void>;
} = {}) {
  const root = await mkdtemp(join(tmpdir(), 'imggen2-segments-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  const source = options.textured ? await texturedSource(options.orientation)
    : await sharp({ create: { width: 1800, height: 900, channels: 3, background: '#123456' } }).png().toBuffer();
  const png = await sharp({ create: { width: 20, height: 30, channels: 4, background: '#12345688' } }).png().toBuffer();
  await writeFile(join(root, 'source.png'), source);
  let submits = 0, inspects = 0, downloaded = 0;
  const cuts = new Map<string, Buffer>();
  /** Where the fake service cut each piece (frame pixels), by index. */
  const cutPlaces: Record<number, { x: number; y: number }> = {};
  let release: () => void = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  const port: SegmentPort = {
    async submit(image) {
      submits++;
      const jpeg = Buffer.from(image.split(',')[1], 'base64');
      const meta = await sharp(jpeg).metadata();
      const [width, height] = options.orientation && options.orientation >= 5 ? [512, 1024] : [1024, 512];
      if (meta.format !== 'jpeg' || meta.width !== width || meta.height !== height) throw Error('invalid resize');
      if (options.textured) await cutFromFrame(jpeg, cuts, cutPlaces);
      return 'provider-job';
    },
    async inspect() {
      inspects++;
      await gate;
      return options.failure ? { state: 'failed', segments: [], code: 'CLOUD_SEGMENT_FAILED' }
        : { state: 'ready', code: null, segments: [
          { index: 0, name: '고양이', maskUrl: 'https://cdn.example/cat.png' },
          { index: 1, name: '나무', maskUrl: 'https://cdn.example/tree.png' },
        ] };
    },
  };
  const { cloud, base, token, client, cloudPost } = await fixtureCloud(t, port, options);
  const service = new SegmentService({ root, cloud: () => options.signedOut ? null : {
    submit: (image, signal) => client.segment(image, signal), inspect: (id, signal) => client.segmentStatus(id, signal),
  }, pause: async () => {}, download: async (url) => {
    downloaded++;
    return options.partial && downloaded === 2 ? Buffer.from('not png') : (cuts.get(url) ?? png);
  }, ...(options.writeManifest ? { writeManifest: options.writeManifest } : {}) });
  const app = express();
  app.use(express.json());
  registerSegmentRoutes(app, { config: { storage: { generatedDir: root } } }, service);
  app.use('/generated', express.static(root));
  const local = await listenCloud(app);
  t.after(() => local.close());
  const post = async (filename = 'source.png') => {
    const response = await fetch(local.base + '/api/segments', { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ filename }) });
    return { status: response.status, body: await response.json() };
  };
  const get = async () => (await fetch(local.base + '/api/segments?filename=source.png')).json();
  const locate = async (filename = 'source.png') => {
    const response = await fetch(local.base + '/api/segments/locate', { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ filename }) });
    return { status: response.status, body: await response.json() };
  };
  return { root, source, png, cloud, client, base, token, service, local, post, get, locate, release, cutPlaces,
    submits: () => submits, inspects: () => inspects, cloudPost };
}
async function texturedSource(orientation?: number): Promise<Buffer> {
  const small = texturedRgb(450, 225, 21);
  const big = sharp(small.data, { raw: { width: 450, height: 225, channels: 3 } }).resize(1800, 900, { kernel: 'nearest' });
  return orientation ? big.jpeg({ quality: 95 }).withMetadata({ orientation }).toBuffer() : big.png().toBuffer();
}
/** The fake service's work: it cuts two pieces out of the frame it was sent and serves them at the two urls it lists. */
async function cutFromFrame(jpeg: Buffer, cuts: Map<string, Buffer>, places: Record<number, { x: number; y: number }>) {
  const { data, info } = await sharp(jpeg).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const frame = { width: info.width, height: info.height, channels: 3 as const, data };
  const plan = [['https://cdn.example/cat.png', 0, 40, 30, 150, 110], ['https://cdn.example/tree.png', 1, 300, 200, 90, 160]] as const;
  for (const [url, index, x, y, w, h] of plan) {
    cuts.set(url, await pngOf(ellipseCrop(frame, x, y, w, h)));
    places[index] = { x, y };
  }
}
