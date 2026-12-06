import { createPublicKey, verify } from "node:crypto";
import { isMpwReleaseVersion, type MpwBundlePin } from "./bundle.js";

/**
 * The MPW update channel: one small signed file that says which MPW release is current.
 *
 *   channel file  {"pointer":"<JSON text>","kid":"<key id>","sig":"<base64 Ed25519 signature of the pointer text>"}
 *   pointer       {"schema":"imggen2.mpw-channel/1","version":"3.4.3","manifestSha256":"…","payloadSha256":"…",
 *                  "distTag":"mpw-plugin-v3.4.3","sourceCommit":"…","loader":1}
 *
 * Trust starts at the public keys in this file and nowhere else: a pointer counts only when one of them signed its exact
 * text. From a verified pointer comes the pin `{version, manifestSha256}` that `verifyMpwBundle` checks a payload against.
 * Nothing here reads a file, the network or the environment; the caller hands over the text and the key list.
 */

export const MPW_CHANNEL_SCHEMA = "imggen2.mpw-channel/1";
/** The loader contract (which files and headings the app reads) this build understands. */
export const MPW_SUPPORTED_LOADER = 1;
/** Two at most: the current release key and, while it is being replaced, the next one. */
export const MPW_CHANNEL_MAX_KEYS = 2;
export const MPW_CHANNEL_MAX_BYTES = 64 << 10;

export interface MpwChannelKey {
  readonly kid: string;
  /** The raw 32-byte Ed25519 public key, base64. */
  readonly publicKey: string;
}

/** Empty until a release key exists. With no key no channel is accepted, so the app stays on the payload it ships. */
export const MPW_CHANNEL_KEYS: readonly MpwChannelKey[] = [];

export interface MpwChannelPointer {
  readonly schema: typeof MPW_CHANNEL_SCHEMA;
  readonly version: string;
  readonly manifestSha256: string;
  readonly payloadSha256: string;
  readonly distTag: string;
  readonly sourceCommit: string;
  readonly loader: number;
}

export interface VerifiedMpwChannel {
  readonly pointer: MpwChannelPointer;
  readonly kid: string;
  /** What a payload of this release must verify against. */
  readonly pin: MpwBundlePin;
}

export type MpwChannelRejection = "no-keys" | "keys-invalid" | "too-large" | "not-json" | "envelope" | "unknown-kid" | "signature" | "pointer";
export type MpwChannelResult = { readonly ok: true; readonly channel: VerifiedMpwChannel } | { readonly ok: false; readonly reason: MpwChannelRejection };

const KID = /^[A-Za-z0-9._-]{1,64}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const COMMIT = /^[0-9a-f]{40}$/;
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const POINTER_FIELDS = ["distTag", "loader", "manifestSha256", "payloadSha256", "schema", "sourceCommit", "version"];
const ENVELOPE_FIELDS = ["kid", "pointer", "sig"];

const plain = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const reject = (reason: MpwChannelRejection): MpwChannelResult => ({ ok: false, reason });

/** Exactly these fields: a missing one and one this build does not know are both refused. */
function hasExactly(value: Record<string, unknown>, fields: readonly string[]): boolean {
  const keys = Object.keys(value).sort();
  return keys.length === fields.length && keys.every((key, index) => key === fields[index]);
}

/** Canonical base64 of exactly `length` bytes. Anything else (other alphabet, missing padding, trailing text) is not it. */
function strictBase64(text: string, length: number): Buffer | undefined {
  const bytes = Buffer.from(text, "base64");
  return bytes.length === length && bytes.toString("base64") === text ? bytes : undefined;
}

function parsePointer(text: string): MpwChannelPointer | undefined {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return undefined; }
  if (!plain(value) || !hasExactly(value, POINTER_FIELDS) || value.schema !== MPW_CHANNEL_SCHEMA) return undefined;
  const { version, manifestSha256, payloadSha256, distTag, sourceCommit, loader } = value;
  if (!isMpwReleaseVersion(version)) return undefined;
  if (typeof manifestSha256 !== "string" || !SHA256.test(manifestSha256) || typeof payloadSha256 !== "string" || !SHA256.test(payloadSha256)) return undefined;
  // The tag becomes part of the address the payload is fetched from, so it is the release's own tag and nothing freer.
  if (distTag !== `mpw-plugin-v${version}`) return undefined;
  if (typeof sourceCommit !== "string" || !COMMIT.test(sourceCommit)) return undefined;
  if (typeof loader !== "number" || !Number.isSafeInteger(loader) || loader < 1) return undefined;
  return { schema: MPW_CHANNEL_SCHEMA, version, manifestSha256, payloadSha256, distTag, sourceCommit, loader };
}

function usableKeys(keys: readonly MpwChannelKey[]): boolean {
  if (keys.length > MPW_CHANNEL_MAX_KEYS) return false;
  const kids = new Set(keys.map((key) => key.kid));
  return kids.size === keys.length && keys.every((key) => KID.test(key.kid) && strictBase64(key.publicKey, 32) !== undefined);
}

function signedBy(key: MpwChannelKey, pointer: string, signature: Buffer): boolean {
  try {
    const publicKey = createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(key.publicKey, "base64")]), format: "der", type: "spki" });
    return verify(null, Buffer.from(pointer, "utf8"), publicKey, signature);
  } catch { return false; }
}

/**
 * Checks a channel file against the key list and returns its pointer. The signature is checked before the pointer is read,
 * so nothing unsigned is interpreted. Never throws: every failure is a reason.
 */
export function verifyMpwChannel(text: string, keys: readonly MpwChannelKey[] = MPW_CHANNEL_KEYS): MpwChannelResult {
  if (keys.length === 0) return reject("no-keys");
  if (!usableKeys(keys)) return reject("keys-invalid");
  if (typeof text !== "string") return reject("not-json");
  if (Buffer.byteLength(text, "utf8") > MPW_CHANNEL_MAX_BYTES) return reject("too-large");
  let envelope: unknown;
  try { envelope = JSON.parse(text); } catch { return reject("not-json"); }
  if (!plain(envelope) || !hasExactly(envelope, ENVELOPE_FIELDS)) return reject("envelope");
  const { pointer, kid, sig } = envelope;
  if (typeof pointer !== "string" || typeof kid !== "string" || typeof sig !== "string") return reject("envelope");
  const key = keys.find((candidate) => candidate.kid === kid);
  if (!key) return reject("unknown-kid");
  const signature = strictBase64(sig, 64);
  if (!signature || !signedBy(key, pointer, signature)) return reject("signature");
  const parsed = parsePointer(pointer);
  if (!parsed) return reject("pointer");
  return { ok: true, channel: { pointer: parsed, kid, pin: { version: parsed.version, manifestSha256: parsed.manifestSha256 } } };
}

function versionParts(version: string): readonly [bigint, bigint, bigint] {
  if (!isMpwReleaseVersion(version)) throw new TypeError("not a major.minor.patch version");
  const [major, minor, patch] = version.split(".");
  return [BigInt(major!), BigInt(minor!), BigInt(patch!)];
}

/** Negative, zero or positive as `a` is older than, the same as or newer than `b`. Both must be major.minor.patch. */
export function compareMpwVersions(a: string, b: string): number {
  const left = versionParts(a), right = versionParts(b);
  for (let index = 0; index < 3; index += 1) {
    if (left[index]! !== right[index]!) return left[index]! < right[index]! ? -1 : 1;
  }
  return 0;
}

export type MpwVersionRejection = "version-form" | "loader" | "major" | "older" | "current" | "same-version-different-sha";
export type MpwVersionVerdict = { readonly ok: true } | { readonly ok: false; readonly reason: MpwVersionRejection };

/**
 * Whether a release may replace what this install has. `bundled` is the payload the app ships; `held` are the downloaded
 * ones it already keeps (active, pending). A release is taken only when it is newer than all of them, of the shipped
 * major and of a loader contract this build reads. `current` is not an error: it is the release the install already has.
 * The shipped payload's version counts as had whatever its content hash: the shipped manifest records the dist commit
 * and the channel's own manifest cannot (it lives inside that commit), so the two never share a hash. Nothing is to be
 * fetched for a version the app carries, and the shipped payload is used when it is as new as a downloaded one.
 * `floor` is the highest version the install has ever held: a release below it is `older` even when the one that set it
 * is gone, so a channel put back to an old signed file takes nobody down. The floor's own version may be fetched again.
 */
export function checkMpwVersionRule(candidate: Pick<MpwChannelPointer, "version" | "manifestSha256" | "loader">, bundled: MpwBundlePin,
  held: readonly MpwBundlePin[] = [], floor: string | null = null): MpwVersionVerdict {
  const known = [bundled, ...held];
  if (!isMpwReleaseVersion(candidate.version) || !known.every((pin) => isMpwReleaseVersion(pin.version))) return { ok: false, reason: "version-form" };
  if (floor !== null && !isMpwReleaseVersion(floor)) return { ok: false, reason: "version-form" };
  if (candidate.loader !== MPW_SUPPORTED_LOADER) return { ok: false, reason: "loader" };
  if (versionParts(candidate.version)[0] !== versionParts(bundled.version)[0]) return { ok: false, reason: "major" };
  // One version names one payload among the signed releases this install keeps: the same number with other content than a
  // downloaded one is refused, never taken as a newer release. The shipped payload is left out: its hash differs from the
  // channel's for the same version (see above), so there it is `current` below.
  if (held.some((pin) => compareMpwVersions(pin.version, candidate.version) === 0 && pin.manifestSha256 !== candidate.manifestSha256)) return { ok: false, reason: "same-version-different-sha" };
  const highest = known.reduce((top, pin) => (compareMpwVersions(pin.version, top) > 0 ? pin.version : top), bundled.version);
  const order = compareMpwVersions(candidate.version, highest);
  if (order < 0 || (floor !== null && compareMpwVersions(candidate.version, floor) < 0)) return { ok: false, reason: "older" };
  if (order === 0) return { ok: false, reason: "current" };
  return { ok: true };
}
