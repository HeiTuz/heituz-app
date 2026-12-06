// 시뮬레이터 계측. 입력과 사진을 Canvas에 넘긴 시각을 따로 모아 손을 뗄 때 한 번만 출력한다.
let sample: { label: string; start: number; inputs: number[]; previews: number[]; lastValue: number; warp: number[][] } | undefined;

export function observeSliderMove(label: string, value: number) {
  if (process.env.EXPO_PUBLIC_HEITUZ_CAPTURE_AUDIT !== "1") return;
  const now = performance.now();
  sample ??= { label, start: now, inputs: [], previews: [], lastValue: NaN, warp: [] };
  if (sample.lastValue === value) return;
  sample.lastValue = value;
  sample.inputs.push(now - sample.start);
}

export function observePreviewCommit() {
  if (sample) sample.previews.push(performance.now() - sample.start);
}

export function timeWarpPreview() {
  const owner = sample;
  if (!owner) return;
  const intervals: number[] = [];
  let previous = performance.now();
  owner.warp.push(intervals);
  return () => {
    const now = performance.now();
    intervals.push(now - previous);
    previous = now;
  };
}

export function finishSliderSample() {
  if (!sample) return;
  const { label, start, inputs, previews, warp } = sample;
  sample = undefined;
  const duration = performance.now() - start;
  // iOS 기기 로그는 긴 행을 자르므로 요약도 별도 행으로 남긴다.
  console.info("HeiTuzDragSummary", JSON.stringify({ label, duration, dev: __DEV__,
    input: intervalSummary(inputs), canvas: intervalSummary(previews) }));
  console.info("HeiTuzEditorDrag", JSON.stringify({ label, duration, inputs, previews, warp }));
}

function intervalSummary(times: number[]) {
  const gaps = times.slice(1).map((time, i) => time - times[i]).sort((a, b) => a - b);
  const middle = Math.floor(gaps.length / 2);
  return { count: times.length, medianMs: gaps.length ? (gaps[middle] + gaps[Math.floor((gaps.length - 1) / 2)]) / 2 : null,
    p95Ms: gaps[Math.ceil(gaps.length * 0.95) - 1] ?? null, maxMs: gaps[gaps.length - 1] ?? null };
}
