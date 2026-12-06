import { basename, dirname, isAbsolute, resolve } from "node:path";
import { lstat, mkdir } from "node:fs/promises";
import type Database from "better-sqlite3";
import {
  discardStaged, inspectPublished, linkStaged, stageFile, type StagedFile,
} from "../atomicPublish.js";
import { embedImageMetadataLossless, isSupportedMetadataFormat } from "../imageMetadataStore.js";
import { invalidateHistoryIndex } from "../historyIndex.js";
import { readImageDimensions } from "../imageDimensions.js";
import { logError } from "../logger.js";
import { getAttempt, patchAttempt, transitionAttempt } from "./ledger.js";
import { discardReceived, loadReceived, ReceivedWriter, saveReceived } from "./receivedStore.js";
import type { AttemptRecord, CommitFile, CommitIntent, CommitPair, ExtraResult } from "./records.js";

/**
 * Atomic commit of a result.
 *
 *   0  keep the provider's bytes in the app's recovery folder (fsynced), so that nothing below can cost them
 *   1  stage the image and its sidecar next to their final names and fsync both
 *   2  record the intent in the ledger (final names, sha256, staging paths): commit point A
 *   3  link the sidecar, then the image, to their final names (exclusive, never overwriting)
 *   4  verify sha256 of what was published, fsync the directory
 *   5  mark the attempt succeeded in the ledger, with the verified file name, sha256 and size: commit point B
 *
 * A crash before 2 leaves only staging files and no result; after 2 the ledger holds
 * everything needed to finish or to prove what is on disk, so recovery never has to ask the
 * provider again. `checkpoint` is the test seam that kills the process between steps.
 *
 * The staged files are the paid result. They are removed only after step 5; a failure anywhere
 * before that leaves them where they are, so the recovery pass (and the next start) can link
 * them from the intent, and no staging file that an intent names is ever treated as garbage. Step 0 covers the
 * case the staged files cannot: a library that cannot be written at all. The bytes then still exist in the recovery
 * folder, and the attempt stays open (commit-failed) until they are published from there.
 *
 * One attempt may produce several images (a multimode call returns a sequence). The first is the attempt's primary
 * result, the rest are its `extras`; every one has its own pair of files and its own entry in the intent, and point B
 * covers them all. A call that delivers its images over time publishes each as it arrives (`PublishSession.add`),
 * which appends to the same intent; point B still comes once, when the call is over.
 */

export interface ResultItem {
  readonly b64: string;
  readonly ext: string;
  readonly meta: Record<string, unknown>;
  /** The file name the library should use (with extension); the unique-name rule still applies. Default: the node id. */
  readonly fileName?: string | undefined;
  /** False stores the provider's bytes as they are (an edit does), with the description only in the sidecar. Default: true. */
  readonly embedMetadata?: boolean | undefined;
  /** The app version written into the image's embedded metadata. */
  readonly version?: string | undefined;
}

export interface ResultToCommit extends ResultItem {
  /** The other images of the same call, in order. */
  readonly extras?: readonly ResultItem[] | undefined;
  /** The call succeeded with less than it was asked for (a sequence cut short); recorded on the attempt, which still succeeds. */
  readonly note?: { readonly reasonCode: string; readonly reason: string } | undefined;
  /**
   * The call published its images as they arrived (`DispatchIo.publish`); this only closes it, with the images that
   * could not be published then. The body fields of this object (b64, ext, meta) are not used.
   */
  readonly progressive?: { readonly remaining: readonly ResultItem[] } | undefined;
}

export interface CommittedResult {
  readonly nodeId: string;
  readonly filename: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly extras: readonly ExtraResult[];
}

export type CommitCheckpoint = (name: "commit-intent-recorded" | "commit-linked") => void | Promise<void>;

export interface CommitOptions {
  readonly checkpoint?: CommitCheckpoint;
  /** The user asked to cancel after the provider had already answered; the result is kept and the attempt says so. */
  readonly canceledAfterResult?: boolean;
  /** Where the provider's bytes are kept first. Omitted: they are not (the staged files are then the only copy). */
  readonly recoveryDir?: string | undefined;
  /** The bytes already are in the recovery folder (the commit is being redone from there). */
  readonly alreadyReceived?: boolean;
}

/**
 * States an attempt may be committed from. `unknown` is included because an attempt can be
 * settled as unknown by another process's recovery while this process still holds the result;
 * the result is then attributed to the attempt after all (the ledger allows unknown ->
 * succeeded only together with the verified result file).
 */
const FINAL_FROM = ["submitting", "accepted", "unknown"] as const;

/** Node ids are generated as `n_<hex>`; anything outside this set is refused, not cleaned up. */
const SAFE_NODE_ID = /^[A-Za-z0-9_-]{1,128}$/;

export class UnsafeResultPathError extends Error {
  readonly code = "RESULT_PATH_UNSAFE";
}

/**
 * The absolute path of a result file, only if it sits directly in `generatedDir`: a bare file
 * name (no separators, not "." or ".."), whose resolved parent is exactly the resolved directory.
 */
export function containedResultPath(generatedDir: string, name: string): string {
  if (name === "" || name === "." || name === ".." || name.includes("\0") || name.includes("/") || name.includes("\\") || isAbsolute(name)) {
    throw new UnsafeResultPathError(`Result file name is unsafe or empty: ${JSON.stringify(name)}`);
  }
  const directory = resolve(generatedDir);
  const target = resolve(directory, name);
  if (dirname(target) !== directory) throw new UnsafeResultPathError(`Result path is outside the generated directory: ${JSON.stringify(name)}`);
  return target;
}

function checkExtension(ext: string): void {
  if (!isSupportedMetadataFormat(ext)) throw new UnsafeResultPathError(`Result extension is not a supported image format: ${JSON.stringify(ext.slice(0, 20))}`);
}

/** Validates what the file names are built from, before anything is staged or recorded. */
function checkNames(nodeId: string, items: readonly ResultItem[], generatedDir: string): void {
  if (!SAFE_NODE_ID.test(nodeId)) throw new UnsafeResultPathError(`Output node id contains unsafe characters: ${JSON.stringify(nodeId.slice(0, 40))}`);
  for (const item of items) {
    checkExtension(item.ext);
    if (item.fileName !== undefined) {
      containedResultPath(generatedDir, item.fileName);
      containedResultPath(generatedDir, `${item.fileName}.json`);
    }
  }
}

async function taken(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/** The first name that is free: the preferred one, then `<stem>_2.<ext>` and on. Both the image and its sidecar must be free. */
async function freeName(generatedDir: string, wanted: string): Promise<string> {
  const dot = wanted.lastIndexOf(".");
  const stem = dot > 0 ? wanted.slice(0, dot) : wanted;
  const suffix = dot > 0 ? wanted.slice(dot) : "";
  for (let n = 1; n <= 100; n += 1) {
    const candidate = n === 1 ? wanted : `${stem}_${n}${suffix}`;
    if (!(await taken(containedResultPath(generatedDir, candidate))) && !(await taken(containedResultPath(generatedDir, `${candidate}.json`)))) return candidate;
  }
  throw Object.assign(new Error(`No free result name for ${wanted}`), { code: "RESULT_NAME_EXHAUSTED" });
}

/** Choosing a free name, recording it in the ledger and linking to it must not interleave with another commit. */
let nameLock: Promise<void> = Promise.resolve();

async function withNameLock<T>(work: () => Promise<T>): Promise<T> {
  const previous = nameLock;
  let release!: () => void;
  nameLock = new Promise<void>((resolveLock) => { release = resolveLock; });
  await previous;
  try {
    return await work();
  } finally {
    release();
  }
}

interface StagedPair {
  readonly image: StagedFile;
  readonly sidecar: StagedFile;
  readonly wanted: string;
}

async function stagePair(generatedDir: string, item: ResultItem, nodeId: string, index: number, defaultVersion: string | undefined): Promise<StagedPair> {
  const version = item.version ?? defaultVersion;
  const stem = index === 0 ? nodeId : `${nodeId}_${index}`;
  const wanted = item.fileName ?? `${stem}.${item.ext}`;
  const imageMeta = { ...item.meta, kind: item.meta.kind || "node", nodeId: item.meta.nodeId || nodeId, format: item.meta.format || item.ext };
  const raw = Buffer.from(item.b64, "base64");
  const bytes = item.embedMetadata === false ? raw : (await embedImageMetadataLossless(raw, item.ext, imageMeta, version ? { version } : {})).buffer;
  // The pixels the provider really returned, which may differ from the requested `size`; embedding metadata does not change them.
  const sidecarMeta = { ...item.meta, ...readImageDimensions(raw) };
  const image = await stageFile(generatedDir, bytes);
  try {
    const sidecar = await stageFile(generatedDir, Buffer.from(JSON.stringify(sidecarMeta, null, 2)));
    return { image, sidecar, wanted };
  } catch (error) {
    await discardStaged(image).catch(() => undefined);
    throw error;
  }
}

function fileOf(dir: string, filename: string, staged: StagedFile): CommitFile {
  return { staging: staged.stagingPath, final: containedResultPath(dir, filename), sha256: staged.sha256, bytes: staged.bytes };
}

const pairsOf = (intent: CommitIntent): CommitPair[] => [{ image: intent.image, sidecar: intent.sidecar }, ...(intent.extras ?? [])];

function stagedOf(file: CommitFile): StagedFile {
  return { stagingPath: file.staging, sha256: file.sha256, bytes: file.bytes };
}

async function publishedMatches(file: CommitFile): Promise<"match" | "absent" | "different"> {
  const found = await inspectPublished(file.final);
  if (found === null) return "absent";
  return found.sha256 === file.sha256 ? "match" : "different";
}

/** `skipPublished`: a pair whose files are already in place needs no staging copy (the recovery path). */
async function linkPair(pair: CommitPair, skipPublished = false): Promise<void> {
  if (skipPublished && (await publishedMatches(pair.image)) === "match" && (await publishedMatches(pair.sidecar)) === "match") return;
  await linkStaged(stagedOf(pair.sidecar), pair.sidecar.final);
  await linkStaged(stagedOf(pair.image), pair.image.final);
}

interface SuccessNote {
  readonly stage: string;
  readonly reasonCode?: string;
  readonly reason?: string;
}

export const CANCELED_AFTER_RESULT: SuccessNote = {
  stage: "committed-after-cancel", reasonCode: "CANCEL_AFTER_RESULT",
  reason: "The cancel request arrived after the provider's result had been received; the result was kept",
};

/** What point B records: the published file's name, sha256 and size (and those of the other images of the call). */
interface VerifiedResult {
  readonly filename: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly extras: readonly ExtraResult[];
}

function verifiedFromIntent(intent: CommitIntent): VerifiedResult {
  return {
    filename: basename(intent.image.final), sha256: intent.image.sha256, bytes: intent.image.bytes,
    extras: (intent.extras ?? []).map((pair) => ({ filename: basename(pair.image.final), sha256: pair.image.sha256, bytes: pair.image.bytes })),
  };
}

function finishSucceeded(db: Database.Database, attemptId: string, note: SuccessNote, result: VerifiedResult): AttemptRecord {
  const done = transitionAttempt(db, { attemptId, from: FINAL_FROM, to: "succeeded",
    patch: { stage: note.stage, reasonCode: note.reasonCode ?? null, reason: note.reason ?? null,
      resultFilename: result.filename, resultSha256: result.sha256, resultBytes: result.bytes, extraResults: result.extras } });
  if (!done) throw Object.assign(new Error("Attempt left its in-flight state before it could be marked succeeded"), { code: "ATTEMPT_NOT_COMMITTABLE" });
  return done;
}

export interface PublishedFile {
  readonly index: number;
  readonly filename: string;
}

export interface SessionOptions {
  readonly version?: string | undefined;
  readonly recoveryDir?: string | undefined;
  readonly checkpoint?: CommitCheckpoint | undefined;
  /** Items that are already in the library (the first `published` of `items`) when the session continues earlier work. */
  readonly items?: readonly ResultItem[];
  readonly published?: number;
  /** The provider's bytes are already in the recovery folder (the commit is being redone from there). */
  readonly alreadyReceived?: boolean;
  /** Take a free name when the one the result asked for is occupied (the result is being published again). */
  readonly avoidTakenNames?: boolean;
}

/**
 * The publication of one attempt's results. A call that returns everything at once uses it once (`finish(items)`); a call
 * that delivers its images over time adds each as it arrives (`add`) and closes with `finish(rest)`.
 *
 * Images are published in the order they were given. If publishing one fails, later ones are kept (in the recovery
 * folder) but not published, so what is in the library is always a prefix of what was received; `finish` publishes the
 * rest, and if that fails too the attempt stays open with the recovery folder as evidence.
 */
export class PublishSession {
  private readonly items: ResultItem[];
  private published: number;
  private deferred: unknown;
  private readonly staged: StagedFile[] = [];
  private writer: ReceivedWriter | null = null;

  constructor(
    private readonly db: Database.Database, private readonly attemptId: string, private readonly nodeId: string,
    private readonly generatedDir: string, private readonly options: SessionOptions = {},
  ) {
    this.items = [...(options.items ?? [])];
    this.published = options.published ?? 0;
  }

  /** How many results were handed to this session. */
  get count(): number { return this.items.length; }

  /** Keeps the bytes of one arriving result; best effort, since the staged files are the evidence once they exist. */
  private async keep(item: ResultItem): Promise<void> {
    if (!this.options.recoveryDir) return;
    try {
      this.writer ??= new ReceivedWriter(this.options.recoveryDir, this.attemptId);
      const received = await this.writer.add(item);
      patchAttempt(this.db, this.attemptId, FINAL_FROM, { received, stage: "received" });
    } catch (error) {
      logError("engine", "received_save_failed", error, { attemptId: this.attemptId });
    }
  }

  /** A result arrived: keep its bytes, and publish it now if everything before it was published. Null when it must wait. */
  async add(item: ResultItem): Promise<PublishedFile | null> {
    checkNames(this.nodeId, [item], this.generatedDir);
    this.items.push(item);
    await this.keep(item);
    if (this.deferred !== undefined) return null;
    try {
      return await this.publishNext();
    } catch (error) {
      this.deferred = error;
      logError("engine", "progressive_publish_deferred", error, { attemptId: this.attemptId });
      return null;
    }
  }

  private async publishNext(): Promise<PublishedFile> {
    const index = this.published;
    const item = this.items[index]!;
    await mkdir(this.generatedDir, { recursive: true });
    const staged = await stagePair(this.generatedDir, item, this.nodeId, index, this.options.version);
    this.staged.push(staged.image, staged.sidecar);
    const intent = await withNameLock(async () => {
      const name = item.fileName === undefined && !this.options.avoidTakenNames ? staged.wanted : await freeName(this.generatedDir, staged.wanted);
      const pair: CommitPair = { image: fileOf(this.generatedDir, name, staged.image), sidecar: fileOf(this.generatedDir, `${name}.json`, staged.sidecar) };
      // An intent recorded before this session published anything describes a commit that did not finish: it is replaced, not extended.
      const current = index > 0 ? (getAttempt(this.db, this.attemptId)?.commitIntent ?? null) : null;
      const planned: CommitIntent = current ? { ...current, extras: [...(current.extras ?? []), pair] } : { ...pair };
      // The result columns are not written here: they mean "verified result" and are set with the state at point B.
      const recorded = patchAttempt(this.db, this.attemptId, FINAL_FROM, { stage: "committing", commitIntent: planned });
      if (!recorded) throw Object.assign(new Error("Attempt left its in-flight state before the result could be committed"), { code: "ATTEMPT_NOT_COMMITTABLE" });
      await this.options.checkpoint?.("commit-intent-recorded");
      await linkPair(pair);
      return planned;
    });
    this.published = index + 1;
    const pairs = pairsOf(intent);
    return { index, filename: basename(pairs[pairs.length - 1]!.image.final) };
  }

  /**
   * Closes the attempt: publishes what is still waiting, then point B. `remaining` are results not yet given to the
   * session (all of them, for a call that returned everything at once).
   */
  async finish(remaining: readonly ResultItem[], note: SuccessNote): Promise<CommittedResult> {
    checkNames(this.nodeId, remaining, this.generatedDir);
    const first = this.items.length;
    this.items.push(...remaining);
    if (this.options.recoveryDir && !this.options.alreadyReceived) await this.keepRemaining(first);
    while (this.published < this.items.length) await this.publishNext();
    await this.options.checkpoint?.("commit-linked");
    const intent = getAttempt(this.db, this.attemptId)!.commitIntent!;
    finishSucceeded(this.db, this.attemptId, note, verifiedFromIntent(intent));
    invalidateHistoryIndex();
    // Only now, with the ledger saying succeeded, are the staging copies garbage. Failing to remove them changes
    // nothing about the result: the attempt is succeeded and is reported so (the orphan sweep removes them later).
    await discardStagedQuietly(this.staged, this.attemptId);
    if (this.options.recoveryDir) await discardReceived(this.options.recoveryDir, this.attemptId);
    const verified = verifiedFromIntent(intent);
    return { nodeId: this.nodeId, filename: verified.filename, sha256: verified.sha256, bytes: verified.bytes, extras: verified.extras };
  }

  /** Results handed over only now (all at once, or the tail of a sequence) are kept before any is staged. */
  private async keepRemaining(from: number): Promise<void> {
    const recoveryDir = this.options.recoveryDir!;
    if (from === 0) {
      try {
        const received = await saveReceived(recoveryDir, this.attemptId, this.items);
        patchAttempt(this.db, this.attemptId, FINAL_FROM, { received, stage: "received" });
      } catch (error) {
        logError("engine", "received_save_failed", error, { attemptId: this.attemptId });
      }
      return;
    }
    for (const item of this.items.slice(from)) await this.keep(item);
  }
}

export async function commitResult(
  db: Database.Database, attempt: AttemptRecord, result: ResultToCommit, generatedDir: string, options: CommitOptions = {},
): Promise<CommittedResult> {
  const session = new PublishSession(db, attempt.id, attempt.outputNodeId, generatedDir, {
    version: result.version, recoveryDir: options.recoveryDir, checkpoint: options.checkpoint,
    ...(options.alreadyReceived ? { alreadyReceived: true } : {}) });
  const note: SuccessNote = options.canceledAfterResult ? CANCELED_AFTER_RESULT
    : result.note ? { stage: "committed-partial", ...result.note } : { stage: "committed" };
  return session.finish([result, ...(result.extras ?? [])], note);
}

/** The close of an attempt whose call published its images as they arrived. */
export function finishProgressive(session: PublishSession, result: ResultToCommit, options: CommitOptions): Promise<CommittedResult> {
  const note: SuccessNote = options.canceledAfterResult ? CANCELED_AFTER_RESULT
    : result.note ? { stage: "committed-partial", ...result.note } : { stage: "committed" };
  return session.finish(result.progressive?.remaining ?? [], note);
}

export type RecoveredCommit =
  | { readonly kind: "succeeded"; readonly how: "published" | "linked-from-staging" | "republished-from-received"; readonly attempt: AttemptRecord }
  | { readonly kind: "no-evidence"; readonly detail: string };

type IntentEvidence = { readonly kind: "ok"; readonly how: "published" | "linked-from-staging" } | { readonly kind: "no-evidence"; readonly detail: string };

/** Makes sure every pair the intent names is in the library, from the library itself or from its staging copy. */
async function completeIntent(intent: CommitIntent): Promise<IntentEvidence> {
  const states = await Promise.all(pairsOf(intent).map(async (pair) => [await publishedMatches(pair.image), await publishedMatches(pair.sidecar)] as const));
  if (states.some((state) => state[0] === "different" || state[1] === "different")) {
    return { kind: "no-evidence", detail: "a different file occupies the result name; it was left untouched" };
  }
  const allPublished = states.every((state) => state[0] === "match" && state[1] === "match");
  if (allPublished) return { kind: "ok", how: "published" };
  if (states.some((state) => state[0] === "match" && state[1] === "absent")) {
    return { kind: "no-evidence", detail: "the image is published but its sidecar is missing or different" };
  }
  for (const pair of pairsOf(intent)) {
    const inPlace = (await publishedMatches(pair.image)) === "match" && (await publishedMatches(pair.sidecar)) === "match";
    if (inPlace) continue;
    const image = await inspectPublished(pair.image.staging);
    const sidecar = await inspectPublished(pair.sidecar.staging);
    if (image?.sha256 !== pair.image.sha256 || sidecar?.sha256 !== pair.sidecar.sha256) {
      return { kind: "no-evidence", detail: "the staged result files are missing or do not match the recorded sha256" };
    }
  }
  for (const pair of pairsOf(intent)) await linkPair(pair, true);
  return { kind: "ok", how: "linked-from-staging" };
}

async function cleanupAfterSuccess(intent: CommitIntent, attemptId: string, recoveryDir: string | undefined): Promise<void> {
  const files = pairsOf(intent).flatMap((pair) => [{ stagingPath: pair.image.staging }, { stagingPath: pair.sidecar.staging }]);
  await discardStagedQuietly(files, attemptId);
  if (recoveryDir) await discardReceived(recoveryDir, attemptId);
}

/**
 * Finishes a commit that stopped halfway, using only what is on disk: the files the intent names (published, or staged
 * and not yet linked), then whatever the recovery folder holds beyond them. Results are published in the order they
 * were received, so the intent's pairs are a prefix of the received list.
 */
export async function recoverCommit(
  db: Database.Database, attempt: AttemptRecord, context: { recoveryDir?: string | undefined; generatedDir?: string | undefined } = {},
): Promise<RecoveredCommit> {
  const intent = attempt.commitIntent;
  const evidence: IntentEvidence = intent ? await completeIntent(intent) : { kind: "no-evidence", detail: "no commit intent was recorded" };
  // An intent whose files cannot be proven is not built on: the results are published again from what was received.
  if (evidence.kind !== "ok" && intent && context.recoveryDir && (await loadReceived(context.recoveryDir, attempt.id))) {
    patchAttempt(db, attempt.id, FINAL_FROM, { commitIntent: null });
  }
  const published = intent && evidence.kind === "ok" ? pairsOf(intent).length : 0;
  const received = context.recoveryDir && context.generatedDir ? await loadReceived(context.recoveryDir, attempt.id) : null;
  const rest = received ? received.slice(published) : [];
  // A selection edit's provider answer is the whole picture changed; it only becomes the result once it is blended into the original,
  // which the commit that never happened would have done. It stays in the recovery folder and the attempt is left for a person.
  if (rest.some((item) => item.meta.selectionPending === true)) {
    return { kind: "no-evidence", detail: "the saved provider result of a selection edit was not blended into the original yet, so it was not published" };
  }
  if (evidence.kind === "ok" && rest.length === 0) {
    const done = finishSucceeded(db, attempt.id, { stage: "recovered" }, verifiedFromIntent(intent!));
    invalidateHistoryIndex();
    await cleanupAfterSuccess(intent!, attempt.id, context.recoveryDir);
    return { kind: "succeeded", how: evidence.how, attempt: done };
  }
  if (!received || !context.recoveryDir || !context.generatedDir) {
    return evidence.kind === "ok" ? { kind: "no-evidence", detail: "the received results could not be read" } : evidence;
  }
  const session = new PublishSession(db, attempt.id, attempt.outputNodeId, context.generatedDir, {
    recoveryDir: context.recoveryDir, items: received.slice(0, published), published, alreadyReceived: true, avoidTakenNames: true });
  await session.finish(rest, { stage: "recovered" });
  // The earlier intent's staged copies (a commit that could not be finished) are garbage now that the results are published.
  if (intent && evidence.kind !== "ok") await discardStagedQuietly(pairsOf(intent).flatMap((pair) => [{ stagingPath: pair.image.staging }, { stagingPath: pair.sidecar.staging }]), attempt.id);
  return { kind: "succeeded", how: "republished-from-received", attempt: getAttempt(db, attempt.id)! };
}

/**
 * Removes staging copies of a result the ledger already holds as succeeded. A failure here is logged and nothing
 * else: it must not turn a stored, verified result into an error (the attempt would be reported unknown while the
 * ledger says succeeded, and the caller would skip everything that follows a success).
 */
async function discardStagedQuietly(files: ReadonlyArray<Pick<StagedFile, "stagingPath">>, attemptId: string): Promise<void> {
  for (const file of files) {
    try {
      await discardStaged(file);
    } catch (error) {
      logError("engine", "staging_discard_failed", error, { attemptId, stagingPath: file.stagingPath });
    }
  }
}
