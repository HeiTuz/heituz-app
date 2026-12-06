import { bundledMpwSource, type MpwBundleSource } from "./bundle.js";

/**
 * The MPW payload this process works with: where it is and the pin it must verify against.
 *
 * The server loader (policy text), the Claude lane (plugin directory, expected version) and the plan hashes (version) all
 * read it from here, so a plan hashed under one MPW is never written with the text of another. The server fixes it once
 * at start, before any route exists (`startup.ts` decides which: the shipped payload, or with updates on a downloaded
 * release that checked out); until then it is the payload shipped with the app.
 *
 * Nothing here chooses, looks for or verifies a payload: the caller hands one over and `verifyMpwBundle` still checks it
 * on every read.
 */

let frozen: MpwBundleSource | undefined;

/** Fixes the payload for this process. A second call throws: two callers that disagree must not both win silently. */
export function freezeActiveMpwSource(source: MpwBundleSource): void {
  if (frozen) throw new Error("The active MPW source is already fixed for this process");
  // Copied, so a later change to the caller's object cannot move the payload.
  frozen = Object.freeze({ root: source.root, pin: Object.freeze({ version: source.pin.version, manifestSha256: source.pin.manifestSha256 }) });
}

export function activeMpwSource(): MpwBundleSource {
  return frozen ?? bundledMpwSource();
}

/** Tests fix a fixture payload and put the process back afterwards. */
export function resetActiveMpwSourceForTests(): void {
  frozen = undefined;
}
