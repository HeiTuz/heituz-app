// M4 시뮬레이터/기기 스크롤 계측. 감사 모드가 꺼져 있으면 아무 일도 하지 않는다.
export type FrameGapSummary = {
  frameCount: number;
  medianMs: number | null;
  p95Ms: number | null;
  p99Ms: number | null;
  maxMs: number | null;
  over33Count: number;
  over33Ratio: number;
};

export type AlbumScrollMeta = {
  thumbCount?: number;
  failedThumbCount?: number;
  run?: number;
};

type ScrollSample = {
  scope: string;
  photoCount: number;
  start: number;
  times: number[];
  rafId: number | null;
};

let sample: ScrollSample | undefined;
let runCounter = 0;

function cancelPendingFrame(current: ScrollSample) {
  if (current.rafId !== null && typeof cancelAnimationFrame === "function") {
    cancelAnimationFrame(current.rafId);
  }
  current.rafId = null;
}

function scheduleNextFrame(owner: ScrollSample) {
  if (typeof requestAnimationFrame !== "function") return;
  owner.rafId = requestAnimationFrame(() => {
    if (sample !== owner) return;
    owner.times.push(performance.now());
    scheduleNextFrame(owner);
  });
}

export function summarizeFrameGaps(times: readonly number[]): FrameGapSummary {
  const gaps = times.slice(1).map((time, i) => time - times[i]).sort((a, b) => a - b);
  const middle = Math.floor(gaps.length / 2);
  let over33Count = 0;
  for (const gap of gaps) if (gap > 33) over33Count += 1;
  return {
    frameCount: times.length,
    medianMs: gaps.length ? (gaps[middle] + gaps[Math.floor((gaps.length - 1) / 2)]) / 2 : null,
    p95Ms: gaps[Math.ceil(gaps.length * 0.95) - 1] ?? null,
    p99Ms: gaps[Math.ceil(gaps.length * 0.99) - 1] ?? null,
    maxMs: gaps[gaps.length - 1] ?? null,
    over33Count,
    over33Ratio: gaps.length ? over33Count / gaps.length : 0,
  };
}

export function startAlbumScrollSample(scope: string, photoCount: number) {
  if (process.env.EXPO_PUBLIC_HEITUZ_CAPTURE_AUDIT !== "1") return;
  if (sample) cancelPendingFrame(sample);
  const next: ScrollSample = { scope, photoCount, start: performance.now(), times: [], rafId: null };
  sample = next;
  scheduleNextFrame(next);
}

export function cancelAlbumScrollSample() {
  if (process.env.EXPO_PUBLIC_HEITUZ_CAPTURE_AUDIT !== "1" && !sample) return;
  if (!sample) return;
  const current = sample;
  sample = undefined;
  cancelPendingFrame(current);
}

export function finishAlbumScrollSample(meta?: AlbumScrollMeta) {
  if (process.env.EXPO_PUBLIC_HEITUZ_CAPTURE_AUDIT !== "1") {
    if (sample) cancelAlbumScrollSample();
    return;
  }
  if (!sample) return;
  const current = sample;
  sample = undefined;
  cancelPendingFrame(current);
  const durationMs = performance.now() - current.start;
  const summary = {
    scope: current.scope,
    photoCount: current.photoCount,
    dev: typeof __DEV__ === "boolean" ? __DEV__ : false,
    run: meta?.run ?? ++runCounter,
    durationMs,
    ...summarizeFrameGaps(current.times),
    thumbCount: meta?.thumbCount ?? null,
    failedThumbCount: meta?.failedThumbCount ?? null,
  };
  console.info("HeiTuzAlbumScrollSummary", JSON.stringify(summary));
}
