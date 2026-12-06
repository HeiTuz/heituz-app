import { setTimeout } from 'node:timers/promises';
import { cloudSegmentViewSchema, segmentUrlSchema, type CloudSegmentView } from '../../shared/cloud/segments.js';
import { SEGMENTS_DIR_NAME } from '../appPaths.js';
import { CloudClientError } from '../cloud/client.js';
import { resolvePublicDownloadTarget } from '../grokImageDownloadPolicy.js';
import { pinnedHttpGet, readPinnedBody } from '../pinnedHttpGet.js';
import { placeStoredSegments } from './locateStored.js';
import { segmentFrame } from './placement.js';
import { readManifest, segmentSource, storeSegments, type Manifest } from './storage.js';

/** One cut-out as the answer lists it. `place` is where it sits in the frame (absent: not looked for yet; null: looked for, not found). */
export type SegmentItemView = Manifest['segments'][number] & { url: string };
export type SegmentState = {
  state: 'none' | 'running' | 'ready' | 'failed' | 'signedOut';
  items: SegmentItemView[];
  sourceHash?: string;
  createdAt?: string;
  /** Size of the frame the positions are in, and of the original (EXIF turned). Present once positions were recorded. */
  frame?: { width: number; height: number };
  source?: { width: number; height: number };
  /** 1 once positions were recorded (even when some are null). Absent on an older cache: ask `locate`. */
  placementVersion?: 1;
  code?: string;
};
export interface SegmentCloud {
  submit(image: string, signal: AbortSignal): Promise<CloudSegmentView>;
  inspect(id: string, signal: AbortSignal): Promise<CloudSegmentView>;
}
type Options = {
  readonly root: string;
  readonly cloud: () => SegmentCloud | null;
  readonly download: (url: string, signal: AbortSignal) => Promise<Uint8Array>;
  readonly pause?: (signal: AbortSignal) => Promise<void>;
  /** Writes the manifest of a position search on an older cache. A seam for tests. */
  readonly writeManifest?: (path: string, data: unknown) => Promise<void>;
};
function ready(manifest: Manifest): SegmentState {
  const prefix = `${SEGMENTS_DIR_NAME}/${manifest.sourceHash}/`;
  return { state: 'ready', sourceHash: manifest.sourceHash, createdAt: manifest.createdAt,
    ...(manifest.frame ? { frame: manifest.frame } : {}), ...(manifest.source ? { source: manifest.source } : {}),
    ...(manifest.placementVersion ? { placementVersion: manifest.placementVersion } : {}),
    items: manifest.segments.map(item => ({ ...item, file: prefix + item.file,
      url: '/generated/' + prefix + item.file })) };
}
export async function downloadSegment(url: string, signal: AbortSignal): Promise<Uint8Array> {
  // Public address only, pinned for the connection (a name that resolves to a private address is refused).
  const target = await resolvePublicDownloadTarget(new URL(segmentUrlSchema.parse(url)), signal)
    .catch(() => { signal.throwIfAborted(); throw new CloudClientError('SEGMENT_DOWNLOAD_FAILED', 502); });
  const response = await pinnedHttpGet(target, signal);
  if (response.status !== 200) { response.cancel(); throw new CloudClientError('SEGMENT_DOWNLOAD_FAILED', 502); }
  return readPinnedBody(response, 25 * 1024 * 1024).catch(() => { signal.throwIfAborted(); throw new CloudClientError('SEGMENT_DOWNLOAD_FAILED', 502); });
}
export class SegmentService {
  private readonly states = new Map<string, SegmentState>();
  private readonly tasks = new Map<string, Promise<void>>();
  private readonly locating = new Map<string, Promise<Manifest>>();
  constructor(private readonly options: Options) {}
  async get(filename: string): Promise<SegmentState> {
    const source = await segmentSource(this.options.root, filename);
    const manifest = await readManifest(this.options.root, source.hash);
    if (manifest) return ready(manifest);
    if (!this.options.cloud()) return { state: 'signedOut', items: [] };
    return this.states.get(source.hash) ?? { state: 'none', sourceHash: source.hash, items: [] };
  }
  async start(filename: string): Promise<SegmentState> {
    const source = await segmentSource(this.options.root, filename), cloud = this.options.cloud();
    const cached = await readManifest(this.options.root, source.hash);
    if (cached) return ready(cached);
    if (!cloud) return { state: 'signedOut', items: [] };
    const existing = this.states.get(source.hash);
    if (existing?.state === 'running') return existing;
    const state: SegmentState = { state: 'running', sourceHash: source.hash, items: [] };
    this.states.set(source.hash, state);
    const task = this.run(source, cloud).finally(() => this.tasks.delete(source.hash));
    this.tasks.set(source.hash, task);
    return state;
  }
  /**
   * Finds the positions of the stored cut-outs of an older cache (made before positions were recorded). Local, free and
   * idempotent: a cache that already has them is returned as it is, and simultaneous calls for one image share one search.
   */
  async locate(filename: string): Promise<SegmentState> {
    const source = await segmentSource(this.options.root, filename);
    const manifest = await readManifest(this.options.root, source.hash);
    if (!manifest) throw new CloudClientError('SEGMENT_NOT_FOUND', 404);
    if (manifest.placementVersion) return ready(manifest);
    const running = this.locating.get(source.hash);
    if (running) return ready(await running);
    const task = placeStoredSegments(this.options.root, manifest, source.bytes, this.options.writeManifest)
      .finally(() => this.locating.delete(source.hash));
    this.locating.set(source.hash, task);
    return ready(await task);
  }
  /** 서버 종료와 호출자가 이미 시작한 작업의 완료를 기다리는 수명 경계. */
  async drain() { await Promise.all([...this.tasks.values(), ...[...this.locating.values()].map(task => task.then(() => undefined, () => undefined))]); }
  private async run(source: Awaited<ReturnType<typeof segmentSource>>, cloud: SegmentCloud) {
    try {
      const cached = await readManifest(this.options.root, source.hash);
      if (cached) { this.states.set(source.hash, ready(cached)); return; }
      const signal = AbortSignal.timeout(180_000);
      const frame = await segmentFrame(source.bytes);
      let job = cloudSegmentViewSchema.parse(await cloud.submit(frame.dataUrl, signal));
      while (job.state === 'running') {
        await (this.options.pause?.(signal) ?? setTimeout(1500, undefined, { signal }));
        job = cloudSegmentViewSchema.parse(await cloud.inspect(job.id, signal));
      }
      if (job.state === 'failed') throw new CloudClientError(job.code ?? 'CLOUD_SEGMENT_FAILED', 502);
      if (!job.segments.length || new Set(job.segments.map(item => item.index)).size !== job.segments.length) {
        throw new CloudClientError('SEGMENT_RESULT_INVALID', 502);
      }
      const manifest = await storeSegments(this.options.root, source.hash, job, this.options.download, signal, frame);
      this.states.set(source.hash, ready(manifest));
    } catch (error) {
      this.states.set(source.hash, { state: 'failed', sourceHash: source.hash, items: [],
        code: error instanceof CloudClientError ? error.code : 'SEGMENT_FAILED' });
    }
  }
}
