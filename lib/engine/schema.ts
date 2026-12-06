import type Database from "better-sqlite3";
import { logEvent } from "../logger.js";

/** `_meta` key holding the ledger schema version. */
export const RUN_LEDGER_SCHEMA_KEY = "run_ledger_schema";
export const RUN_LEDGER_SCHEMA_VERSION = "8";

/**
 * Execution ledger: runs -> run_steps -> attempts.
 *
 * Evidence rules enforced by the database itself, not only by the code above it:
 *  - an attempt that reached a terminal state never changes state again, with one exception:
 *    `unknown` may become `succeeded`, but only in the same statement that newly records the
 *    verified result file and its sha256 (a paid result that turned up late is not discarded).
 *    "Newly" is compared against the row before the statement: a row that already carried a file name and
 *    hash from an earlier write cannot be flipped to `succeeded` by a statement that merely repeats them
 *    (schema 4). The engine therefore writes the result columns only at commit point B, together with the state.
 *  - attempts are never deleted, and a run or step with attempts cannot be deleted either
 *    (no ON DELETE CASCADE anywhere); sessions are not referenced, so deleting a session
 *    leaves its billing evidence in place
 *  - a user's decision to stop treating an attempt in doubt as a hold lives in its own table (schema 8,
 *    `hold_dismissals`), never on the attempt: the attempt row is not touched by it. A dismissal is never deleted and
 *    can be revoked exactly once (the only UPDATE the triggers allow), so "undo" is a record too.
 * Status columns carry no CHECK list on purpose: a later state must not need a table rebuild
 * (awaiting_user, skipped and blocked_unknown arrived with schema 3 that way). The state machine lives in shared/run/states.ts and in the
 * compare-and-set updates of ledger.ts.
 */
const DDL = `
CREATE TABLE IF NOT EXISTS runs (
  id            TEXT PRIMARY KEY,
  request_id    TEXT NOT NULL UNIQUE,
  session_id    TEXT,
  graph_version INTEGER,
  mode          TEXT NOT NULL,
  source        TEXT NOT NULL,
  status        TEXT NOT NULL,
  plan          TEXT NOT NULL,
  fingerprint   TEXT NOT NULL,
  spend_cap     REAL,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  finished_at   INTEGER
);
CREATE INDEX IF NOT EXISTS idx_runs_session ON runs(session_id, created_at);
CREATE INDEX IF NOT EXISTS idx_runs_status ON runs(status);

CREATE TABLE IF NOT EXISTS run_steps (
  id                      TEXT PRIMARY KEY,
  run_id                  TEXT NOT NULL REFERENCES runs(id),
  ordinal                 INTEGER NOT NULL,
  node_id                 TEXT NOT NULL,
  node_type               TEXT NOT NULL,
  type_version            INTEGER NOT NULL,
  input_hash              TEXT NOT NULL,
  request_hash            TEXT NOT NULL,
  status                  TEXT NOT NULL,
  reuse                   TEXT NOT NULL,
  reused_from_attempt_id  TEXT,
  latest_attempt_id       TEXT,
  created_at              INTEGER NOT NULL,
  updated_at              INTEGER NOT NULL,
  UNIQUE (run_id, ordinal)
);
CREATE INDEX IF NOT EXISTS idx_run_steps_run ON run_steps(run_id);
CREATE INDEX IF NOT EXISTS idx_run_steps_hash ON run_steps(input_hash, status);
CREATE INDEX IF NOT EXISTS idx_run_steps_node ON run_steps(node_id, status);

CREATE TABLE IF NOT EXISTS attempts (
  id                     TEXT PRIMARY KEY,
  run_id                 TEXT NOT NULL REFERENCES runs(id),
  step_id                TEXT NOT NULL REFERENCES run_steps(id),
  number                 INTEGER NOT NULL,
  supersedes_attempt_id  TEXT REFERENCES attempts(id),
  status                 TEXT NOT NULL,
  provider               TEXT NOT NULL,
  model                  TEXT NOT NULL,
  renderer               TEXT,
  billing                TEXT NOT NULL,
  supports_reconcile     INTEGER NOT NULL,
  request_hash           TEXT NOT NULL,
  input_hash             TEXT NOT NULL,
  request_snapshot       TEXT NOT NULL,
  output_node_id         TEXT NOT NULL,
  provider_task_id       TEXT,
  stage                  TEXT,
  reason_code            TEXT,
  reason                 TEXT,
  result_filename        TEXT,
  result_sha256          TEXT,
  result_bytes           INTEGER,
  commit_intent          TEXT,
  owner_pid              INTEGER NOT NULL,
  owner_instance         TEXT NOT NULL,
  owner_started_at       INTEGER,
  created_at             INTEGER NOT NULL,
  submitted_at           INTEGER,
  accepted_at            INTEGER,
  finished_at            INTEGER,
  updated_at             INTEGER NOT NULL,
  UNIQUE (step_id, number)
);
CREATE INDEX IF NOT EXISTS idx_attempts_status ON attempts(status);
CREATE INDEX IF NOT EXISTS idx_attempts_step ON attempts(step_id);
CREATE INDEX IF NOT EXISTS idx_attempts_run ON attempts(run_id);

-- Schema 7: one request that stands for k attempts (an image call with n = k). The attempts stay rows of their own; this only
-- links them, in order, so the one outcome of the request can be settled over all of them (lib/engine/ledgerBatch.ts).
CREATE TABLE IF NOT EXISTS attempt_batches (
  id          TEXT PRIMARY KEY,
  run_id      TEXT NOT NULL REFERENCES runs(id),
  size        INTEGER NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS attempt_batch_members (
  attempt_id  TEXT PRIMARY KEY REFERENCES attempts(id),
  batch_id    TEXT NOT NULL REFERENCES attempt_batches(id),
  position    INTEGER NOT NULL,
  UNIQUE (batch_id, position)
);

CREATE TRIGGER IF NOT EXISTS attempts_are_evidence
BEFORE DELETE ON attempts
BEGIN
  SELECT RAISE(ABORT, 'attempts are never deleted');
END;

-- Schema 8: the user's decision to stop treating an attempt in doubt as a hold. The attempt itself is untouched: this says
-- what the user was shown and decided, not what happened at the provider. One row per attempt; one press of the user is one
-- decision_id shared by every row it covered. revoked_at is set once by "undo" and never cleared.
CREATE TABLE IF NOT EXISTS hold_dismissals (
  id             TEXT PRIMARY KEY,
  decision_id    TEXT NOT NULL,
  attempt_id     TEXT NOT NULL REFERENCES attempts(id),
  role           TEXT NOT NULL,
  attempt_state  TEXT NOT NULL,
  attempt_stage  TEXT,
  reconcilable   INTEGER NOT NULL,
  origin         TEXT NOT NULL,
  created_at     INTEGER NOT NULL,
  revoked_at     INTEGER
);
CREATE INDEX IF NOT EXISTS idx_hold_dismissals_decision ON hold_dismissals(decision_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_hold_dismissals_active ON hold_dismissals(attempt_id) WHERE revoked_at IS NULL;
`;

/**
 * Replaced on every migration like FINAL_STATE_TRIGGER, so a rule fixed later reaches databases that already have the table.
 * A dismissal is a record: it is never deleted, and the one thing that may change is `revoked_at`, from NULL to a time, once.
 */
const DISMISSAL_TRIGGERS = `
DROP TRIGGER IF EXISTS hold_dismissals_are_records;
CREATE TRIGGER hold_dismissals_are_records
BEFORE DELETE ON hold_dismissals
BEGIN
  SELECT RAISE(ABORT, 'hold dismissals are never deleted');
END;
DROP TRIGGER IF EXISTS hold_dismissals_revoke_once;
CREATE TRIGGER hold_dismissals_revoke_once
BEFORE UPDATE ON hold_dismissals
WHEN OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
  OR NEW.id IS NOT OLD.id OR NEW.decision_id IS NOT OLD.decision_id OR NEW.attempt_id IS NOT OLD.attempt_id
  OR NEW.role IS NOT OLD.role OR NEW.attempt_state IS NOT OLD.attempt_state OR NEW.attempt_stage IS NOT OLD.attempt_stage
  OR NEW.reconcilable IS NOT OLD.reconcilable OR NEW.origin IS NOT OLD.origin OR NEW.created_at IS NOT OLD.created_at
BEGIN
  SELECT RAISE(ABORT, 'a hold dismissal is only revoked, once');
END;
`;

/**
 * Replaced on every migration (a trigger cannot be altered), so a database created by schema 1,
 * whose trigger had no exception, ends up with the current rule.
 */
const FINAL_STATE_TRIGGER = `
DROP TRIGGER IF EXISTS attempts_terminal_is_final;
CREATE TRIGGER attempts_terminal_is_final
BEFORE UPDATE OF status ON attempts
WHEN OLD.status IN ('succeeded', 'failed', 'unknown', 'canceled') AND NEW.status <> OLD.status
  AND NOT (OLD.status = 'unknown' AND NEW.status = 'succeeded'
           AND NEW.result_sha256 IS NOT NULL AND NEW.result_filename IS NOT NULL
           AND OLD.result_sha256 IS NOT NEW.result_sha256 AND OLD.result_filename IS NOT NEW.result_filename)
BEGIN
  SELECT RAISE(ABORT, 'attempt state is final');
END;
`;

function addMissingColumns(database: Database.Database): void {
  const columns = (database.prepare("PRAGMA table_info(attempts)").all() as Array<{ name: string }>).map((column) => column.name);
  // Schema 1 -> 2: the start time of the owning process, so a recycled pid is not taken for the owner.
  if (!columns.includes("owner_started_at")) database.exec("ALTER TABLE attempts ADD COLUMN owner_started_at INTEGER");
  // Schema 2 -> 3: a run has several steps. Each has its own job id (the events a client follows) and,
  // when it was skipped, the reason; the plan holds the rest.
  const stepColumns = (database.prepare("PRAGMA table_info(run_steps)").all() as Array<{ name: string }>).map((column) => column.name);
  if (!stepColumns.includes("job_request_id")) database.exec("ALTER TABLE run_steps ADD COLUMN job_request_id TEXT");
  if (!stepColumns.includes("reason_code")) database.exec("ALTER TABLE run_steps ADD COLUMN reason_code TEXT");
  if (!stepColumns.includes("reason")) database.exec("ALTER TABLE run_steps ADD COLUMN reason TEXT");
  database.exec("CREATE INDEX IF NOT EXISTS idx_run_steps_job ON run_steps(job_request_id)");
  // Schema 4 -> 5: results beyond the first (a multimode sequence), the record of the provider's bytes kept in the
  // recovery folder, and the idempotency key a client named its request with (the classic routes).
  if (!columns.includes("extra_results")) database.exec("ALTER TABLE attempts ADD COLUMN extra_results TEXT");
  if (!columns.includes("received")) database.exec("ALTER TABLE attempts ADD COLUMN received TEXT");
  const runColumns = (database.prepare("PRAGMA table_info(runs)").all() as Array<{ name: string }>).map((column) => column.name);
  if (!runColumns.includes("idempotency_key")) database.exec("ALTER TABLE runs ADD COLUMN idempotency_key TEXT");
  database.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_runs_idempotency ON runs(idempotency_key) WHERE idempotency_key IS NOT NULL");
  // Schema 5 -> 6: a step can produce text (a prompt written by MPW). The text is written with the state at the moment the
  // attempt succeeds, like the result file of an image step; it is what a later step with the same input takes instead of asking again.
  if (!columns.includes("result_text")) database.exec("ALTER TABLE attempts ADD COLUMN result_text TEXT");
  database.exec("CREATE INDEX IF NOT EXISTS idx_attempts_input ON attempts(input_hash, status)");
  // The hash of the wish itself: the same for the form, a graph node, the classic screen and the CLI that ask for the same thing,
  // and not changed by the text an MPW step happens to write. Holds on a generation intent are keyed on it.
  if (!columns.includes("intent_hash")) database.exec("ALTER TABLE attempts ADD COLUMN intent_hash TEXT");
  database.exec("CREATE INDEX IF NOT EXISTS idx_attempts_intent ON attempts(intent_hash, status)");
}

/**
 * Schema 4 -> 5: the classic routes' own 24-hour idempotency table is retired. A key now names a run in the ledger
 * (`runs.idempotency_key`), and the run's request id is what a repeat is recognized by. The rows were only a cache of
 * the responses of requests that had already finished under the previous build, so nothing a retry could be saved
 * from is lost by dropping them; how many there were is logged.
 */
function retireIdempotencyTable(database: Database.Database): number {
  const exists = database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'idempotency_keys'").get();
  if (!exists) return 0;
  const rows = Number(database.prepare("SELECT COUNT(*) FROM idempotency_keys").pluck().get() ?? 0);
  database.exec("DROP TABLE idempotency_keys");
  return rows;
}

/**
 * Creates the ledger tables. Idempotent, and it throws on failure: unlike the edge-port
 * backfill, an engine without its ledger must not start (getDb then closes the handle and
 * the next call retries from scratch).
 */
/**
 * Schema 3 -> 4: before, the engine wrote `result_filename`/`result_sha256`/`result_bytes` when it recorded the commit
 * intent (point A), long before the result was verified and published. Those values on an attempt that is not
 * succeeded are copies of what its `commit_intent` already says, and with the new trigger they would make a late
 * `unknown -> succeeded` look like a repeat. They are cleared where the intent still holds the same facts; the
 * result columns now mean "verified result" and are set together with the state.
 */
function clearUnverifiedResultColumns(database: Database.Database): void {
  database.exec(`UPDATE attempts SET result_filename = NULL, result_sha256 = NULL, result_bytes = NULL
    WHERE status <> 'succeeded' AND commit_intent IS NOT NULL AND (result_sha256 IS NOT NULL OR result_filename IS NOT NULL)`);
}

export function migrateRunLedger(database: Database.Database): void {
  let retiredIdempotencyRows = 0;
  database.transaction(() => {
    const previous = Number(database.prepare("SELECT value FROM _meta WHERE key = ?").pluck().get(RUN_LEDGER_SCHEMA_KEY) ?? 0);
    database.exec(DDL);
    addMissingColumns(database);
    if (previous < 4) clearUnverifiedResultColumns(database);
    if (previous < 5) retiredIdempotencyRows = retireIdempotencyTable(database);
    database.exec(FINAL_STATE_TRIGGER);
    database.exec(DISMISSAL_TRIGGERS);
    database.prepare("INSERT OR REPLACE INTO _meta (key, value) VALUES (?, ?)")
      .run(RUN_LEDGER_SCHEMA_KEY, RUN_LEDGER_SCHEMA_VERSION);
  }).immediate();
  if (retiredIdempotencyRows > 0) logEvent("engine", "idempotency_table_retired", { rows: retiredIdempotencyRows });
}
