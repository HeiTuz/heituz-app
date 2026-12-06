import assert from "node:assert/strict";
import { test } from "node:test";
import { createEnrollmentJobs, type EnrollmentJob } from "./enrollmentJob";

function fixture() {
  const jobs: (EnrollmentJob | null)[] = [];
  const settled: boolean[] = [];
  const reserved: EnrollmentJob["kind"][] = [];
  const timers: (() => void)[] = [];
  const stopped: number[] = [];
  const runner = createEnrollmentJobs((job) => jobs.push(job), (run) => {
    timers.push(run);
    const index = timers.length - 1;
    return () => stopped.push(index);
  });
  const wallet = {
    reserve(kind: EnrollmentJob["kind"]) {
      reserved.push(kind);
      return { finish: (success: boolean) => settled.push(success) };
    },
  };
  return { runner, jobs, settled, reserved, timers, stopped, wallet };
}

test("잔액이 부족하면 작업을 표시하거나 실행하지 않는다", () => {
  const { runner, jobs, timers } = fixture();
  assert.equal(runner.start("face", { reserve: () => null }, 1, () => true), false);
  assert.deepEqual(jobs, []);
  assert.deepEqual(timers, []);
});

test("대기 중인 작업은 중복 예약을 막고 실패 후 다시 시작할 수 있다", () => {
  const { runner, jobs, settled, reserved, timers, wallet } = fixture();
  assert.equal(runner.start("face", wallet, 1, () => false), true);
  assert.equal(runner.start("face", wallet, 1, () => true), false);
  assert.equal(runner.start("body", wallet, 1, () => true), false);
  assert.deepEqual(reserved, ["face"]);
  timers[0]();
  assert.equal(runner.start("body", wallet, 1, () => true), true);
  timers[1]();
  timers[1]();
  assert.deepEqual(settled, [false, true]);
  assert.deepEqual(jobs.map((job) => job?.status), ["pending", "failed", "pending", "done"]);
  assert.deepEqual(jobs.map((job) => job?.id), [1, 1, 2, 2]);
  assert.equal(jobs[0]?.startedAt, jobs[1]?.startedAt);
});

test("취소된 작업은 예약을 한 번만 풀고 새 작업 중에도 뒤늦게 결과를 반영하지 않는다", () => {
  const { runner, jobs, settled, timers, stopped, wallet } = fixture();
  runner.start("body", wallet, 1, () => assert.fail("취소된 결과를 반영했어요."));
  runner.clear();
  runner.clear(false);
  runner.start("face", wallet, 1, () => true);
  timers[0]();
  assert.deepEqual(stopped, [0]);
  assert.deepEqual(settled, [false]);
  assert.equal(jobs[1], null);
  assert.equal(jobs[2]?.status, "pending");
  timers[1]();
  assert.deepEqual(settled, [false, true]);
  assert.equal(jobs[3]?.status, "done");
});
