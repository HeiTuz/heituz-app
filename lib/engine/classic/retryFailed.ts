import type Database from "better-sqlite3";
import { getRun, listAttempts, listSteps } from "../ledger.js";
import type { ClassicSubmitInput } from "./submit.js";

export class RetryFailedError extends Error {
  readonly status = 400;
  readonly code = "RETRY_FAILED_INVALID";
}

export function failedClassicAttempts(db: Database.Database, runId: string) {
  const run = getRun(db, runId);
  if (!run || run.source !== "direct" || run.plan.surface !== "generate") {
    throw new RetryFailedError("실패한 이미지 생성 묶음만 다시 요청할 수 있습니다.");
  }
  if (["planned", "running", "awaiting_user"].includes(run.status)) {
    throw new RetryFailedError("진행 중인 묶음은 종료된 뒤 다시 요청하세요.");
  }
  const latest = new Set(listSteps(db, runId).map((step) => step.latestAttemptId));
  const failed = listAttempts(db, { runId }).filter((attempt) => latest.has(attempt.id) && attempt.status === "failed");
  if (failed.length === 0) throw new RetryFailedError("다시 요청할 실패 이미지가 없습니다. 결과 미확인 이미지는 제외됩니다.");
  return { run, failed };
}

/** 원장에는 참조 원본 대신 해시만 있으므로 호출자가 원래 입력을 다시 제공한다. */
export function validateFailedRetry(input: ClassicSubmitInput, requestHash: string): void {
  const runId = input.body.retryFailedRunId;
  if (runId === undefined) return;
  if (typeof runId !== "string") throw new RetryFailedError("원래 실행 ID가 필요합니다.");
  const { run, failed } = failedClassicAttempts(input.core.db, runId);
  if (!input.idempotencyKey || input.idempotencyKey === run.idempotencyKey || input.requestId === run.requestId) {
    throw new RetryFailedError("새 요청 ID와 멱등 키가 필요합니다.");
  }
  if (input.count !== failed.length || input.supersedes.length > 0 || input.sessionId !== run.sessionId
      || failed.some((attempt) => attempt.requestHash !== requestHash)) {
    throw new RetryFailedError("원래 입력과 설정으로 실패한 장수만 다시 요청해야 합니다.");
  }
}
