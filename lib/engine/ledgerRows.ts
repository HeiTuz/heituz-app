import type { AttemptState, ReusePlan, RunPlan, RunState, StepState } from "../../shared/run/index.js";
import type { AttemptRecord, CommitIntent, ExtraResult, ReceivedRecord, RunRecord, StepRecord } from "./records.js";

export interface RunRow {
  id: string; request_id: string; session_id: string | null; graph_version: number | null; mode: string; source: string;
  status: string; plan: string; fingerprint: string; spend_cap: number | null; created_at: number; updated_at: number;
  finished_at: number | null; idempotency_key?: string | null;
}
export interface StepRow {
  id: string; run_id: string; ordinal: number; node_id: string; node_type: string; type_version: number;
  input_hash: string; request_hash: string; status: string; reuse: string; reused_from_attempt_id: string | null;
  latest_attempt_id: string | null; job_request_id: string | null; reason_code: string | null; reason: string | null;
}
export interface AttemptRow {
  id: string; run_id: string; step_id: string; number: number; supersedes_attempt_id: string | null; status: string;
  provider: string; model: string; renderer: string | null; billing: string; supports_reconcile: number;
  request_hash: string; input_hash: string; intent_hash: string | null; request_snapshot: string; output_node_id: string;
  provider_task_id: string | null; stage: string | null; reason_code: string | null; reason: string | null;
  result_filename: string | null; result_sha256: string | null; result_bytes: number | null; result_text: string | null;
  commit_intent: string | null; extra_results: string | null; received: string | null; owner_pid: number; owner_instance: string; owner_started_at: number | null; created_at: number;
  submitted_at: number | null; accepted_at: number | null; finished_at: number | null; updated_at: number;
}

function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function toRun(row: RunRow): RunRecord {
  return {
    id: row.id, requestId: row.request_id, sessionId: row.session_id, graphVersion: row.graph_version,
    mode: row.mode, source: row.source as RunRecord["source"], status: row.status as RunState,
    plan: parseJson<RunPlan>(row.plan, {} as RunPlan), fingerprint: row.fingerprint, spendCap: row.spend_cap,
    idempotencyKey: row.idempotency_key ?? null, createdAt: row.created_at, updatedAt: row.updated_at, finishedAt: row.finished_at,
  };
}

export function toStep(row: StepRow): StepRecord {
  return {
    id: row.id, runId: row.run_id, ordinal: row.ordinal, nodeId: row.node_id, nodeType: row.node_type,
    typeVersion: row.type_version, inputHash: row.input_hash, requestHash: row.request_hash,
    status: row.status as StepState, reuse: parseJson<ReusePlan>(row.reuse, { policy: "never", candidate: null, applied: false }),
    reusedFromAttemptId: row.reused_from_attempt_id, latestAttemptId: row.latest_attempt_id,
    jobRequestId: row.job_request_id, reasonCode: row.reason_code, reason: row.reason,
  };
}

export function toAttempt(row: AttemptRow): AttemptRecord {
  return {
    id: row.id, runId: row.run_id, stepId: row.step_id, number: row.number, supersedes: row.supersedes_attempt_id,
    status: row.status as AttemptState, provider: row.provider, model: row.model, renderer: row.renderer,
    billing: row.billing, supportsReconcile: row.supports_reconcile === 1, requestHash: row.request_hash,
    inputHash: row.input_hash, intentHash: row.intent_hash ?? null, requestSnapshot: parseJson<Record<string, unknown>>(row.request_snapshot, {}),
    outputNodeId: row.output_node_id, providerTaskId: row.provider_task_id, stage: row.stage,
    reasonCode: row.reason_code, reason: row.reason, resultFilename: row.result_filename,
    resultSha256: row.result_sha256, resultBytes: row.result_bytes, resultText: row.result_text ?? null,
    extraResults: parseJson<ExtraResult[]>(row.extra_results, []),
    commitIntent: parseJson<CommitIntent | null>(row.commit_intent, null),
    received: parseJson<ReceivedRecord | null>(row.received, null), ownerPid: row.owner_pid,
    ownerInstance: row.owner_instance, ownerStartedAt: row.owner_started_at, createdAt: row.created_at, submittedAt: row.submitted_at,
    acceptedAt: row.accepted_at, finishedAt: row.finished_at, updatedAt: row.updated_at,
  };
}
