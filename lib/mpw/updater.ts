import { createHash } from "node:crypto";
import { logEvent, logWarn } from "../logger.js";
import { offlinePreviewEnabled } from "../offlinePreview.js";
import { bundledMpwSource, MpwBundleError, type MpwBundlePin, type MpwBundleSource } from "./bundle.js";
import { checkMpwVersionRule, compareMpwVersions, MPW_CHANNEL_KEYS, MPW_CHANNEL_MAX_BYTES, verifyMpwChannel, type MpwChannelKey, type MpwChannelPointer,
  type VerifiedMpwChannel } from "./channel.js";
import { checkMpwBundleCompat } from "./compat.js";
import { loadMpwState, normalizeMpwEtag, updateMpwState, type MpwLastCheck, type MpwUpdateState } from "./update-state.js";
import { commitMpwStaging, createMpwStaging, mpwStoreSound, refreshMpwChannelFile, removeMpwStaging, writeMpwStagedBundle } from "./update-store.js";
import { defaultMpwUpdateGet, defaultMpwUpdateScheduler, fetchMpwUpdateFile, mpwChannelUrl, mpwErrorWord, mpwPayloadUrl, MpwUpdateFailure,
  type MpwFetchIo, type MpwUpdateGet, type MpwUpdateScheduler } from "./update-transport.js";

/**
 * The one check for a newer MPW a server makes shortly after it starts.
 *
 * It asks the signed channel file which release is current. A release this install does not have is downloaded, checked
 * as a whole (signature, hashes, the path rules, the loaders and the Claude lane's identity check) in a staging folder,
 * moved to `versions/` and noted as waiting. It is never used by the process that fetched it: the next start promotes it
 * (`startup.ts`), so the MPW a running server works with does not change under it.
 *
 * Nothing here throws and nothing is retried. Whatever goes wrong, the staging folder is removed, the releases the state
 * names stay as they were, and the state keeps one line about how the check ended. Off, in the offline preview, or while
 * the app has no release key, no request is made and nothing is written. The same when the folder is not to be worked
 * in: `mpw/` or `versions/` is a link, or the state file is there but cannot be read.
 */

export const MPW_UPDATE_DELAY_MS = 3_000;
/** The payload file: every plugin file in base64 with the manifest, so a third more than the bundle's own limit. */
export const MPW_PAYLOAD_MAX_BYTES = 24 << 20;
const CHANNEL_TIMEOUT_MS = 15_000;
const PAYLOAD_TIMEOUT_MS = 60_000;
// No cookie, credential or query goes with a request: this header and, for the channel file, If-None-Match.
const REQUEST_HEADERS = { "User-Agent": "HeiTuz" };

export interface MpwUpdaterOptions {
  /** `mpw.autoUpdate`, already off for the runtimes that never update. Off: no request, no timer, no file. */
  readonly enabled: boolean;
  readonly configDir: string;
  readonly keys?: readonly MpwChannelKey[] | undefined;
  /** The payload the app ships. Tests hand in a fixture. */
  readonly bundled?: MpwBundleSource | undefined;
  readonly get?: MpwUpdateGet | undefined;
  readonly scheduler?: MpwUpdateScheduler | undefined;
  readonly now?: (() => number) | undefined;
  /** Read for the offline preview only, where the updater stays off whatever `enabled` says. */
  readonly env?: NodeJS.ProcessEnv | undefined;
  /** How long after `start()` the check runs. */
  readonly delayMs?: number | undefined;
  /**
   * Told when a check that was made ends and how, whatever was saved: a channel file that has not changed leaves no line
   * in the state, so the server keeps this for its status. Not called when no check is made (off, no key) or it was stopped.
   */
  readonly onCheck?: ((check: { readonly at: string; readonly outcome: string }) => void) | undefined;
}

export interface MpwUpdateCheck {
  /** `staged` (a release now waits), `current`, `not-modified`, `disabled`, `no-keys`, `stopped`, or the word of a failure. */
  readonly outcome: string;
  readonly detail?: string | undefined;
  readonly pending?: MpwBundlePin | undefined;
}

export interface MpwUpdater {
  /** Schedules the one check and returns what cancels it (and aborts it when it is running). */
  start(): () => void;
  /** Runs the check now. Calls that overlap share one run. Never rejects. */
  check(): Promise<MpwUpdateCheck>;
}

interface Run {
  readonly configDir: string;
  readonly keys: readonly MpwChannelKey[];
  readonly bundled: MpwBundleSource;
  readonly io: MpwFetchIo;
  readonly now: () => number;
}

interface Payload { readonly manifestText: string; readonly files: Map<string, Uint8Array> }

const sha256 = (data: Uint8Array): string => createHash("sha256").update(data).digest("hex");
const plain = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const held = (state: MpwUpdateState): MpwBundlePin[] => [state.active, state.pending].flatMap((pin) => (pin ? [pin] : []));
/** Whether the state names this very release as active or waiting: its folder is in `versions/`. */
const holds = (state: MpwUpdateState, pin: MpwBundlePin): boolean => held(state).some((own) => own.version === pin.version && own.manifestSha256 === pin.manifestSha256);
const raised = (floor: string | null, version: string): string => (floor !== null && compareMpwVersions(floor, version) >= 0 ? floor : version);

function lastCheckOf(run: Run, outcome: string, detail?: string): MpwLastCheck {
  const at = new Date(run.now()).toISOString();
  // Cut to what the state file holds; a longer reason is in the log.
  return detail ? { at, outcome, detail: detail.slice(0, 200) } : { at, outcome };
}

/**
 * The payload file `{"manifest":"<manifest.json text>","files":{"<path>":"<base64>"}}` as the signed pointer names it:
 * the file's sha256 first, so nothing unsigned is parsed, then the manifest's. Paths are judged where they are written.
 */
function readPayload(body: Buffer, pointer: MpwChannelPointer): Payload {
  if (sha256(body) !== pointer.payloadSha256) throw new MpwUpdateFailure("payload-sha");
  let value: unknown;
  try { value = JSON.parse(body.toString("utf8")); } catch { throw new MpwUpdateFailure("payload-form"); }
  if (!plain(value) || Object.keys(value).sort().join() !== "files,manifest" || typeof value.manifest !== "string" || !plain(value.files)) throw new MpwUpdateFailure("payload-form");
  if (sha256(Buffer.from(value.manifest, "utf8")) !== pointer.manifestSha256) throw new MpwUpdateFailure("payload-manifest-sha");
  const files = new Map<string, Uint8Array>();
  for (const [path, encoded] of Object.entries(value.files)) {
    const bytes = typeof encoded === "string" ? Buffer.from(encoded, "base64") : undefined;
    if (!bytes || bytes.toString("base64") !== encoded) throw new MpwUpdateFailure("payload-form", "a file is not canonical base64");
    files.set(path, bytes);
  }
  return { manifestText: value.manifest, files };
}

/** Writes the release to a staging folder, runs every check before activation and moves it to `versions/`. A refused release leaves nothing. */
async function stageRelease(run: Run, channelText: string, payload: Payload, pin: MpwBundlePin): Promise<void> {
  let staging: string | undefined;
  try {
    staging = await createMpwStaging(run.configDir);
    await writeMpwStagedBundle(staging, { channelText, manifestText: payload.manifestText, files: payload.files });
    const compat = await checkMpwBundleCompat({ root: staging, pin });
    if (compat.ok === false) throw new MpwUpdateFailure(`compat-${compat.check}`, compat.reason);
    await commitMpwStaging(run.configDir, staging, pin);
  } catch (error) {
    if (staging) await removeMpwStaging(staging);
    if (error instanceof MpwUpdateFailure) throw error;
    if (error instanceof MpwBundleError) throw new MpwUpdateFailure("payload-refused", error.message);
    throw new MpwUpdateFailure("storage", mpwErrorWord(error));
  }
}

/** Notes the release as waiting, with the channel's ETag, unless the state has moved past it since the check began. */
async function saveStaged(run: Run, channel: VerifiedMpwChannel, etag: string | null): Promise<MpwUpdateCheck> {
  const { pointer, pin } = channel;
  let outcome = "staged";
  await updateMpwState(run.configDir, (state) => {
    // Asked again of the state as it is now: another run may have noted this release, or a newer one, meanwhile.
    const rule = checkMpwVersionRule(pointer, run.bundled.pin, held(state), state.floor);
    if (rule.ok === false) outcome = rule.reason === "current" ? "current" : `version-${rule.reason}`;
    const lastCheck = lastCheckOf(run, outcome, pointer.version);
    if (rule.ok === true) return { ...state, pending: pin, etag, floor: raised(state.floor, pin.version), lastCheck };
    // The ETag is kept only with a release this install has: a later 304 then means there is nothing to fetch.
    return { ...state, etag: holds(state, pin) ? etag : state.etag, lastCheck };
  });
  if (outcome !== "staged") return { outcome, detail: pointer.version };
  logEvent("mpw", "update.staged", { version: pin.version });
  return { outcome, detail: pointer.version, pending: pin };
}

/**
 * The channel names no newer release: the end, and no failure. `current` is a release this install has (or the payload
 * the app ships, whatever its content hash), `older` one below it; a channel behind this install is simply asked again at the next start.
 */
async function noteNotNewer(run: Run, channel: VerifiedMpwChannel, channelText: string, etag: string | null, current: boolean): Promise<MpwUpdateCheck> {
  const { pointer, pin } = channel;
  const outcome = current ? "current" : "version-older";
  // The same release under a new signature (a key being replaced): its folder takes the new channel file, so it still
  // starts once the old key is gone. When that fails the ETag is not kept, and the next start tries again.
  const carried = !current || await refreshMpwChannelFile(run.configDir, pin, channelText).then(() => true, () => false);
  if (!carried) logWarn("mpw", "update.channel_not_refreshed", { version: pin.version });
  await updateMpwState(run.configDir, (latest) => ({ ...latest, lastCheck: lastCheckOf(run, outcome, pointer.version),
    // Kept only with a downloaded release the state names, which every start checks again and drops with its ETag. The
    // shipped payload is a fact about this build, not this folder: another build here must not be told 304 on its account.
    etag: current && carried && holds(latest, pin) ? etag : latest.etag }));
  return { outcome, detail: pointer.version };
}

async function checkOnce(run: Run): Promise<MpwUpdateCheck> {
  const { state, known } = await loadMpwState(run.configDir);
  // A state that is there but unread says nothing of what this install holds: nothing is asked or saved on a guess.
  if (!known) throw new MpwUpdateFailure("storage", "state-unreadable");
  // The saved ETag stands for a release the state names; with none beside it, it stands for nothing and is not sent.
  const condition = state.etag && held(state).length > 0 ? { "If-None-Match": state.etag } : {};
  const channel = await fetchMpwUpdateFile(run.io, mpwChannelUrl(), { what: "channel", maxBytes: MPW_CHANNEL_MAX_BYTES, timeoutMs: CHANNEL_TIMEOUT_MS,
    headers: { ...REQUEST_HEADERS, ...condition } });
  // The channel file this install already acted on: nothing is written, not even the time of the check.
  if (!channel.body) return { outcome: "not-modified" };
  const channelText = channel.body.toString("utf8");
  const verified = verifyMpwChannel(channelText, run.keys);
  if (verified.ok === false) throw new MpwUpdateFailure(`channel-${verified.reason}`);
  const { pointer, pin } = verified.channel;
  const etag = normalizeMpwEtag(channel.etag);
  const rule = checkMpwVersionRule(pointer, run.bundled.pin, held(state), state.floor);
  if (rule.ok === false) {
    if (rule.reason !== "current" && rule.reason !== "older") throw new MpwUpdateFailure(`version-${rule.reason}`, pointer.version);
    return noteNotNewer(run, verified.channel, channelText, etag, rule.reason === "current");
  }
  const payload = await fetchMpwUpdateFile(run.io, mpwPayloadUrl(pointer.distTag), { what: "payload", maxBytes: MPW_PAYLOAD_MAX_BYTES, timeoutMs: PAYLOAD_TIMEOUT_MS, headers: REQUEST_HEADERS });
  if (!payload.body) throw new MpwUpdateFailure("payload-http", String(payload.status));
  await stageRelease(run, channelText, readPayload(payload.body, pointer), pin);
  return saveStaged(run, verified.channel, etag);
}

/** The check with every failure turned into its outcome: a warning in the log and one line in the state. */
async function runCheck(run: Run): Promise<MpwUpdateCheck> {
  try {
    // A link in place of `mpw/` or `versions/`: nothing is read or written through it, not even the note of this check.
    if (!(await mpwStoreSound(run.configDir))) {
      logWarn("mpw", "update.check_failed", { outcome: "storage", detail: "not-a-folder" });
      return { outcome: "storage", detail: "not-a-folder" };
    }
    return await checkOnce(run);
  } catch (error) {
    const failure = error instanceof MpwUpdateFailure ? error : new MpwUpdateFailure("error", mpwErrorWord(error));
    // A server that is shutting down writes nothing more.
    if (failure.outcome === "stopped") return { outcome: "stopped" };
    try {
      logWarn("mpw", "update.check_failed", { outcome: failure.outcome, ...(failure.detail ? { detail: failure.detail } : {}) });
      await updateMpwState(run.configDir, (state) => ({ ...state, lastCheck: lastCheckOf(run, failure.outcome, failure.detail) }));
    } catch { /* the note is best effort: the check has already failed */ }
    return failure.detail ? { outcome: failure.outcome, detail: failure.detail } : { outcome: failure.outcome };
  }
}

export function createMpwUpdater(options: MpwUpdaterOptions): MpwUpdater {
  const stop = new AbortController();
  const scheduler = options.scheduler ?? defaultMpwUpdateScheduler;
  const keys = options.keys ?? MPW_CHANNEL_KEYS;
  // An empty folder name would be read relative to the working directory: that is no config folder.
  const off = !options.enabled || !options.configDir || offlinePreviewEnabled(options.env ?? process.env);
  const now = options.now ?? Date.now;
  let inflight: Promise<MpwUpdateCheck> | null = null;
  const told = (result: MpwUpdateCheck): MpwUpdateCheck => {
    // A listener that fails changes nothing about the check.
    try { if (result.outcome !== "stopped") options.onCheck?.({ at: new Date(now()).toISOString(), outcome: result.outcome }); } catch { /* see above */ }
    return result;
  };
  const check = (): Promise<MpwUpdateCheck> => {
    if (off) return Promise.resolve({ outcome: "disabled" });
    // Without a key no channel file can be accepted, so none is asked for.
    if (keys.length === 0) return Promise.resolve({ outcome: "no-keys" });
    inflight ??= runCheck({ configDir: options.configDir, keys, bundled: options.bundled ?? bundledMpwSource(), now,
      io: { get: options.get ?? defaultMpwUpdateGet, scheduler, stop: stop.signal } }).then(told).finally(() => { inflight = null; });
    return inflight;
  };
  return {
    check,
    start() {
      if (off || keys.length === 0) return () => undefined;
      const handle = scheduler.setTimeout(() => { void check(); }, options.delayMs ?? MPW_UPDATE_DELAY_MS);
      return () => { scheduler.clearTimeout(handle); stop.abort(); };
    },
  };
}

/** What a server calls after it listens: schedules the one check and returns what stops it. */
export function startMpwUpdateCheck(options: MpwUpdaterOptions): () => void {
  return createMpwUpdater(options).start();
}
