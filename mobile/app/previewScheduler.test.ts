import assert from "node:assert/strict";
import { test } from "node:test";
import { createPreviewScheduler } from "./previewScheduler";

function harness() {
  const frames = new Set<() => void>();
  const started: number[] = [];
  const startFrames: number[] = [];
  let frameNumber = 0;
  const published: number[] = [];
  const discarded: number[] = [];
  const errors: unknown[] = [];
  const drawing: boolean[] = [];
  const renders = new Map<number, { resolve: (value: number) => void; reject: (error: Error) => void }>();
  const scheduler = createPreviewScheduler({
    scheduleFrame: (draw) => {
      frames.add(draw);
      return () => { frames.delete(draw); };
    },
    render: ({ input }: { input: number }) => {
      assert.equal(renders.size, 0);
      started.push(input);
      startFrames.push(frameNumber);
      return new Promise<number>((resolve, reject) => { renders.set(input, { resolve, reject }); });
    },
    publish: (value) => { published.push(value); },
    discard: (value) => { discarded.push(value); },
    reportError: (error) => { errors.push(error); },
    setDrawing: (value) => { drawing.push(value); },
  });

  function frame() {
    frameNumber++;
    const callbacks = [...frames];
    frames.clear();
    for (const draw of callbacks) draw();
  }

  async function finish(input: number, error?: Error) {
    const render = renders.get(input);
    assert.ok(render);
    renders.delete(input);
    if (error) render.reject(error);
    else render.resolve(input);
    await Promise.resolve();
  }

  return { scheduler, frames, frame, finish, started, startFrames, published, discarded, errors, drawing };
}

test("같은 프레임에서 렌더가 끝나면 다음 프레임까지 최신 요청을 기다린다", async () => {
  const h = harness();
  h.scheduler.submit({ input: 0 });
  h.scheduler.submit({ input: 1 });
  h.frame();
  h.scheduler.submit({ input: 2 });
  h.scheduler.submit({ input: 3 });
  assert.deepEqual(h.started, [1]);

  await h.finish(1);
  assert.deepEqual(h.published, [1]);
  assert.deepEqual(h.started, [1]);
  assert.deepEqual(h.drawing, [true]);
  h.scheduler.submit({ input: 4 });
  h.frame();
  h.scheduler.submit({ input: 5 });

  await h.finish(4);
  assert.deepEqual(h.published, [1, 4]);
  h.frame();
  await h.finish(5);
  assert.deepEqual(h.started, [1, 4, 5]);
  assert.deepEqual(h.startFrames, [1, 2, 3]);
  assert.deepEqual(h.published, [1, 4, 5]);
  assert.deepEqual(h.drawing, [true, false]);
});

test("종료 시 예약 프레임을 취소하고 진행 중인 결과와 대기 입력을 버린다", async () => {
  const scheduled = harness();
  scheduled.scheduler.submit({ input: 1 });
  scheduled.scheduler.dispose();
  assert.equal(scheduled.frames.size, 0);
  assert.deepEqual(scheduled.started, []);

  const running = harness();
  running.scheduler.submit({ input: 1 });
  running.frame();
  running.scheduler.submit({ input: 2 });
  running.scheduler.dispose();
  running.scheduler.submit({ input: 3 });
  await running.finish(1);
  assert.deepEqual(running.published, []);
  assert.deepEqual(running.discarded, [1]);
  assert.deepEqual(running.started, [1]);
  assert.equal(running.frames.size, 0);

  const pastFrame = harness();
  pastFrame.scheduler.submit({ input: 1 });
  pastFrame.frame();
  pastFrame.frame();
  pastFrame.scheduler.submit({ input: 2 });
  pastFrame.scheduler.dispose();
  await pastFrame.finish(1);
  assert.deepEqual(pastFrame.started, [1]);
  assert.deepEqual(pastFrame.discarded, [1]);
});

test("실패 후 최신 요청을 계속 처리하고 마지막 실패를 알린 뒤 다시 렌더할 수 있다", async () => {
  const h = harness();
  h.scheduler.submit({ input: 1 });
  h.frame();
  h.scheduler.submit({ input: 2 });
  h.frame();
  await h.finish(1, new Error("superseded"));
  assert.deepEqual(h.errors, []);
  assert.deepEqual(h.started, [1, 2]);
  const error = new Error("last render failed");
  await h.finish(2, error);
  assert.deepEqual(h.errors, [error]);
  assert.deepEqual(h.drawing, [true, false]);

  h.scheduler.submit({ input: 3 });
  h.frame();
  await h.finish(3);
  assert.deepEqual(h.published, [3]);
  assert.deepEqual(h.drawing, [true, false, true, false]);
});

test("다음 프레임을 지난 렌더는 완료 즉시 최신 요청만 시작한다", async () => {
  const h = harness();
  h.scheduler.submit({ input: 1 });
  h.frame();
  h.frame();
  h.frame();
  h.scheduler.submit({ input: 2 });
  h.scheduler.submit({ input: 3 });
  assert.deepEqual(h.started, [1]);

  await h.finish(1);
  assert.deepEqual(h.published, [1]);
  assert.deepEqual(h.started, [1, 3]);
  assert.deepEqual(h.startFrames, [1, 3]);

  h.scheduler.submit({ input: 4 });
  await h.finish(3);
  assert.deepEqual(h.started, [1, 3]);
  h.frame();
  await h.finish(4);
  assert.deepEqual(h.startFrames, [1, 3, 4]);
  assert.deepEqual(h.published, [1, 3, 4]);
  assert.deepEqual(h.drawing, [true, false]);
});

test("cancel clears pending input and scheduled frame without disposing scheduler", async () => {
  const h = harness();
  h.scheduler.submit({ input: 1 });
  assert.equal(h.frames.size, 1);
  h.scheduler.cancel();
  assert.equal(h.frames.size, 0);
  assert.deepEqual(h.drawing, [true, false]);
  h.frame();
  assert.deepEqual(h.started, []);

  h.scheduler.submit({ input: 2 });
  h.frame();
  await h.finish(2);
  assert.deepEqual(h.published, [2]);
  assert.deepEqual(h.drawing, [true, false, true, false]);
});
