import assert from "node:assert/strict";
import { test } from "node:test";
import {
  beginGeneration, generationDelayMs, generationProgress, generationSlowHint, generationWaitHint,
  markGenerationCompleted, outputFollowup,
} from "./trialGeneration.ts";

test("기본 대기는 6초 뒤 한 번만 끝나고 60초 전 문구를 유지한다", () => {
  assert.equal(generationDelayMs(undefined), 6_000);
  const started = 1_000_000;
  const run = beginGeneration(started, generationDelayMs(undefined));
  const before = generationProgress(run, started + 5_999);
  assert.equal(before.elapsedSeconds, 5);
  assert.equal(before.waitHint, generationWaitHint);
  assert.equal(before.complete, false);
  const due = generationProgress(run, started + 6_000);
  assert.equal(due.complete, true);
  const done = markGenerationCompleted(run);
  const again = generationProgress(done, started + 6_000);
  assert.equal(again.complete, false);
  assert.equal(markGenerationCompleted(done), done);
});

test("느린 시험은 70초이고 60초를 넘으면 보조 문구만 바뀐다", () => {
  assert.equal(generationDelayMs("1"), 70_000);
  const started = 5_000;
  const run = beginGeneration(started, 70_000);
  const atSixty = generationProgress(run, started + 60_000);
  assert.equal(atSixty.elapsedSeconds, 60);
  assert.equal(atSixty.waitHint, generationWaitHint);
  assert.equal(atSixty.complete, false);
  const late = generationProgress(run, started + 65_000);
  assert.equal(late.elapsedSeconds, 65);
  assert.equal(late.waitHint, generationSlowHint);
  const finished = generationProgress(run, started + 70_000);
  assert.equal(finished.complete, true);
  assert.equal(generationProgress(markGenerationCompleted(run), started + 80_000).complete, false);
});

test("같은 시작 시각으로 다시 보면 경과가 더해지지 않는다", () => {
  const run = beginGeneration(10_000, 6_000);
  const first = generationProgress(run, 15_000);
  const resumed = generationProgress(run, 15_000);
  assert.equal(first.elapsedSeconds, 5);
  assert.equal(resumed.elapsedSeconds, 5);
  assert.equal(generationProgress(run, 19_000).elapsedSeconds, 9);
});

test("완료된 생성은 다시 시작하지 않고 같은 출력 작업만 이어받는다", () => {
  assert.equal(outputFollowup(false, false, false), "start");
  assert.equal(outputFollowup(true, false, true), "reattach");
  assert.equal(outputFollowup(true, true, true), "done");
  assert.equal(outputFollowup(true, false, false), "done");
});
