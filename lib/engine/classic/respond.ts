import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type Database from "better-sqlite3";
import type { RuntimeContext } from "../../runtimeContext.js";
import { dataUrlFromB64 } from "../../routeHelpers.js";
import { listAttempts, listSteps, type NodeHold } from "../ledger.js";
import type { AttemptRecord, RunRecord } from "../records.js";
import { dismissalResolver } from "../holdDismissals.js";
import { NO_TEXT, toRunView } from "../runView.js";
import type { ClassicSubmitOutcome } from "./submit.js";

/**
 * What a classic route answers when the ledger has something to say before anything is sent: the request is a repeat
 * of one it already has, it is in conflict with one, or an earlier attempt of the same wish may have been billed and
 * is not known to have ended.
 */

export interface ClassicAnswer {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

const holdDetails = (hold: NodeHold) => ({ runId: hold.runId, requestId: hold.requestId, attemptId: hold.attemptId, state: hold.state,
  stage: hold.stage, reconcilable: hold.reconcilable });

/** The 409 for a wish whose earlier attempt is in doubt. It names every attempt in doubt, so the client can look again or decide. */
export function uncertainAnswer(outcome: Extract<ClassicSubmitOutcome, { kind: "uncertain" }>, requestId: string): ClassicAnswer {
  const first = outcome.holds[0]!;
  const tooFew = outcome.reason === "too-few-steps";
  const running = outcome.reason === "superseder-running";
  return {
    status: 409,
    body: {
      error: running ? "A new generation over the earlier attempt is already running; wait for it to finish"
        : tooFew ? "More earlier attempts of this request are in doubt than images asked for; ask for at least that many to generate anew"
        : "An earlier generation of this request may have finished and been billed; look at it again, or generate anew explicitly",
      code: "RUN_STEP_UNCERTAIN", requestId, status: 409,
      details: { ...holdDetails(first), intentKey: outcome.intentKey, holds: outcome.holds.map(holdDetails), reason: outcome.reason },
    },
  };
}

export function conflictAnswer(outcome: Extract<ClassicSubmitOutcome, { kind: "duplicate" | "id-conflict" }>, requestId: string): ClassicAnswer {
  const code = outcome.kind === "duplicate" ? outcome.conflict : "REQUEST_ID_CONFLICT";
  return {
    status: 409,
    body: { error: code === "IDEMPOTENCY_KEY_CONFLICT" ? "Idempotency-Key was already used for a different request" : "This request id belongs to a different request",
      code: code ?? "REQUEST_ID_CONFLICT", requestId, status: 409 },
  };
}

interface StoredImage { filename: string; url: string; image?: string }

/** The stored file, with its bytes as a data URL when `inline`; without, only that it is still there (a caller that lists many files does not carry them). */
async function readImage(ctx: RuntimeContext, filename: string, inline: boolean): Promise<StoredImage | null> {
  try {
    const full = join(ctx.config.storage.generatedDir, filename);
    const url = `/generated/${filename}`;
    if (!inline) { await stat(full); return { filename, url }; }
    const bytes = await readFile(full);
    const ext = filename.split(".").pop() ?? "png";
    return { filename, url, image: dataUrlFromB64(ext, bytes.toString("base64")) };
  } catch {
    return null;
  }
}

function latestAttemptsByStep(db: Database.Database, run: RunRecord): AttemptRecord[] {
  const attempts = listAttempts(db, { runId: run.id });
  return listSteps(db, run.id).map((step) => attempts.filter((attempt) => attempt.stepId === step.id).at(-1)).filter((attempt): attempt is AttemptRecord => Boolean(attempt));
}

/** The stored files of the attempts that succeeded: the primary result of each, and the other images of a multimode call. */
async function storedImages(ctx: RuntimeContext, attempts: readonly AttemptRecord[], inline: boolean) {
  const images: StoredImage[] = [];
  for (const attempt of attempts) {
    if (attempt.status !== "succeeded") continue;
    for (const filename of [attempt.resultFilename, ...attempt.extraResults.map((extra) => extra.filename)]) {
      const found = filename ? await readImage(ctx, filename, inline) : null;
      if (found) images.push(found);
    }
  }
  return images;
}

/**
 * What a repeat of a request the ledger already has is answered with: the run as it stands and, for what succeeded, the
 * stored images. Asking again never sends anything; it is how a client learns how its request ended.
 */
export async function replayAnswer(db: Database.Database, ctx: RuntimeContext, run: RunRecord, options: { inline?: boolean } = {}): Promise<ClassicAnswer> {
  const steps = listSteps(db, run.id);
  const attempts = latestAttemptsByStep(db, run);
  const images = await storedImages(ctx, attempts, options.inline ?? true);
  const allAttempts = listAttempts(db, { runId: run.id });
  const view = toRunView(run, steps, allAttempts, NO_TEXT, dismissalResolver(db, allAttempts));
  const doubt = attempts.find((attempt) => attempt.status === "unknown" || attempt.stage === "resume-pending" || attempt.stage === "commit-failed");
  const failed = attempts.find((attempt) => attempt.status === "failed" || attempt.status === "canceled");
  const first = images[0];
  return {
    status: 200,
    body: {
      ok: images.length > 0, requestId: run.requestId, runId: run.id, state: run.status, deduplicated: true, idempotentReplay: true,
      ...(first ? { filename: first.filename, url: first.url, ...(first.image === undefined ? {} : { image: first.image }) } : {}),
      ...(images.length > 1 ? { images, count: images.length } : {}),
      ...(doubt ? { outcome: "unknown", attemptId: doubt.id, reasonCode: doubt.reasonCode } : {}),
      ...(!first && failed ? { error: failed.reason ?? "The request did not produce an image", code: failed.reasonCode ?? "GENERATE_FAILED" } : {}),
      run: view,
    },
  };
}

/** True once the run has settled, whatever the outcome: a repeat of it can be answered with a result, not just with "still running". */
export function isSettledRun(run: RunRecord): boolean {
  return run.status !== "planned" && run.status !== "running" && run.status !== "awaiting_user";
}
