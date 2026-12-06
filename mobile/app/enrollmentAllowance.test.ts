import assert from "node:assert/strict";
import { test } from "node:test";
import { createEnrollmentAllowance, type SheetKind, type SupportSnapshot } from "./enrollmentAllowance";
import { createEnrollmentJobs } from "./enrollmentJob";
import { initialAccount, type TrialAccount } from "./trialCloud";

function fixture(credits = 0, saved: readonly string[] = [], accountFields: Partial<TrialAccount> = {}) {
  let account: TrialAccount = { ...initialAccount, method: "apple", agreed: true, credits, ...accountFields };
  let snapshot: SupportSnapshot | undefined;
  let failWrite = false;
  const stored = new Set(saved);
  const writes: string[] = [];
  const key = (kind: SheetKind, slot: number) => `${kind}-${slot}`;
  const markers = {
    exists: (kind: SheetKind, slot: number) => stored.has(key(kind, slot)),
    write(kind: SheetKind, slot: number) {
      if (failWrite) throw new Error("writeSync 실패");
      writes.push(key(kind, slot));
      stored.add(key(kind, slot));
    },
  };
  const changeAccount = (update: (current: TrialAccount) => TrialAccount) => { account = update(account); };
  const launch = () => createEnrollmentAllowance(markers, () => account, changeAccount, (next) => { snapshot = next; });
  return {
    launch, changeAccount, writes,
    get account() { return account; },
    get support() { return snapshot; },
    failWrites(value: boolean) { failWrite = value; },
  };
}

test("무료 예약은 성공 때만 한 번 사용하고 앱을 다시 실행해도 종류별 사용 횟수를 읽는다", () => {
  const f = fixture();
  const wallet = f.launch();
  const face = wallet.reserve("face");
  assert.ok(face);
  assert.equal(wallet.reserve("face"), null);
  assert.equal(wallet.reserve("body"), null);
  face.finish(false);
  face.finish(true);
  assert.deepEqual(f.writes, []);
  assert.equal(wallet.quote("face").remaining, 1);
  assert.deepEqual(wallet.quote("body"), { remaining: 0, amount: 8, enough: false });
  assert.equal(wallet.reserve("body"), null);
  const nextFace = wallet.reserve("face");
  assert.ok(nextFace);
  nextFace.finish(true);
  nextFace.finish(true);
  nextFace.finish(false);
  assert.deepEqual(f.writes, ["face-1"]);
  const restarted = f.launch();
  assert.deepEqual(restarted.quote("face"), { remaining: 0, amount: 8, enough: false });
  assert.deepEqual(restarted.quote("body"), { remaining: 0, amount: 8, enough: false });
  assert.equal(restarted.reserve("face"), null);
  assert.equal(restarted.reserve("body"), null);
  assert.equal(f.account.freeUsed, false);
  assert.equal(f.account.freeDay, undefined);
});

test("유료 취소는 자신의 차감분만 환불하고 다른 작업의 잔액과 오늘의 1장 상태를 보존한다", () => {
  const f = fixture(15, ["face-1"]);
  const wallet = f.launch();
  const canceled = wallet.reserve("face");
  assert.ok(canceled);
  assert.equal(f.account.credits, 7);
  f.changeAccount((account) => ({ ...account, credits: account.credits + 10 }));
  f.changeAccount((account) => ({ ...account, credits: account.credits - 3, freeUsed: true, freeDay: "2026-11-29" }));
  canceled.finish(false);
  canceled.finish(false);
  assert.equal(f.account.credits, 22);
  assert.equal(f.account.freeUsed, true);
  assert.equal(f.account.freeDay, "2026-11-29");
  const paid = wallet.reserve("face");
  assert.ok(paid);
  paid.finish(true);
  paid.finish(false);
  assert.equal(f.account.credits, 14);
  assert.deepEqual(f.writes, []);
});

test("사용 동의와 로그인 전에는 무료 슬롯도 예약하지 않는다", () => {
  assert.equal(fixture(8, [], { method: null }).launch().reserve("face"), null);
  assert.equal(fixture(8, [], { agreed: false }).launch().reserve("face"), null);
  assert.equal(fixture(8, [], { agreed: false }).launch().reserve("body"), null);
});

test("저장 실패에도 작업은 완료되고 사용을 유지하며 재시도 뒤 재실행에 반영한다", () => {
  const f = fixture();
  const wallet = f.launch();
  const timers: (() => void)[] = [];
  const statuses: (string | undefined)[] = [];
  const jobs = createEnrollmentJobs((job) => statuses.push(job?.status), (run) => {
    timers.push(run);
    return () => timers.pop();
  });
  f.failWrites(true);
  assert.equal(jobs.start("face", wallet, 1, () => true), true);
  assert.doesNotThrow(() => timers[0]());
  assert.deepEqual(statuses, ["pending", "done"]);
  assert.equal(wallet.quote("face").remaining, 0);
  assert.match(f.support?.error ?? "", /지원 사용 기록을 기기에 저장하지 못했어요/);
  assert.equal(wallet.retrySupportSave(), false);
  f.failWrites(false);
  assert.equal(wallet.retrySupportSave(), true);
  assert.equal(wallet.retrySupportSave(), true);
  assert.equal(f.support?.error, null);
  assert.deepEqual(f.writes, ["face-1"]);
  assert.equal(f.launch().quote("face").remaining, 0);
});
