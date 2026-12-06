import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync, type Dirent } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { PinnedHttpResponse } from "../lib/pinnedHttpGet.ts";
import type { MpwBundleSource } from "../lib/mpw/bundle.ts";
import type { MpwUpdateGet, MpwUpdateScheduler } from "../lib/mpw/update-transport.ts";
import { writeMpwFixtureBundle } from "./_mpwBundleFixture.mjs";
import { buildMpwFixtureRelease, KEY_A, signMpwChannel } from "./_mpwChannelFixture.mjs";

/**
 * A stand-in for the host the MPW updater reads (no socket, no clock): replies by address, a record of every request, and
 * timers a test fires by hand.
 *
 *   const host = fakeMpwHost(serveMpwRelease(buildMpwFixtureRelease(), { etag: '"v1"' }));
 *   const updater = createMpwUpdater({ enabled: true, configDir, keys: [KEY_A.trusted], get: host.get, scheduler: manualScheduler() });
 */

export const CHANNEL_URL = "https://raw.githubusercontent.com/HeiTuz/MPW/dist/imggen2/channel.json";
export const payloadUrlOf = (version: string): string => `https://raw.githubusercontent.com/HeiTuz/MPW/mpw-plugin-v${version}/imggen2/payload.json`;

export type MpwFixtureRelease = ReturnType<typeof buildMpwFixtureRelease>;

/** The version of the stand-in shipped payload: below every release these tests publish, whatever the pin in code is. */
export const SHIPPED_FIXTURE_VERSION = "3.3.13";
/** What marks the stand-in shipped payload's text, so a test can tell it from a downloaded release. */
export const SHIPPED_FIXTURE_MARK = "SHIPPED_FIXTURE_MPW";

/**
 * A stand-in for the payload the app ships, written under `root`. Tests hand it in as `bundled`, so "newer than the
 * shipped payload" does not depend on the real pin and a sync of resources/mpw fails none of them.
 */
export async function writeShippedMpwFixture(root: string): Promise<MpwBundleSource> {
  return writeMpwFixtureBundle(root, { version: SHIPPED_FIXTURE_VERSION, reference: true,
    files: { "skills/mpw/SKILL.md": `---\nversion: "${SHIPPED_FIXTURE_VERSION}"\n---\n## 작성과 검수\n${SHIPPED_FIXTURE_MARK}` } });
}

/** A chunk that never comes: the body stops there without ending. */
export const STALL = Symbol("stall");

export interface FakeReply {
  readonly status?: number;
  /** The body, or the chunks of one; an Error among the chunks breaks the stream there and STALL leaves it open. */
  readonly body?: string | Buffer | ReadonlyArray<string | Buffer | Error | typeof STALL> | null;
  readonly headers?: Record<string, string>;
}

export interface FakeRequest { readonly url: string; readonly headers: Record<string, string>; readonly signal: AbortSignal }
export type FakeRoute = FakeReply | ((request: FakeRequest) => FakeReply | Promise<FakeReply>);

function streamOf(body: FakeReply["body"]): Readable | null {
  if (body === null || body === undefined) return null;
  const chunks = Array.isArray(body) ? body : [body];
  return Readable.from((async function* () {
    for (const chunk of chunks) {
      if (chunk instanceof Error) throw chunk;
      if (chunk === STALL) await new Promise(() => undefined);
      yield Buffer.from(chunk as string | Buffer);
    }
  })());
}

function responseOf(url: string, reply: FakeReply, onCancel: () => void): PinnedHttpResponse {
  const headers = Object.fromEntries(Object.entries(reply.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value]));
  const body = streamOf(reply.body);
  return { url, status: reply.status ?? 200, headers: { get: (name) => headers[name.toLowerCase()] ?? null }, body,
    cancel: () => { onCancel(); body?.destroy(); } };
}

/** Replies by full address; an address without a route answers 404. `requests` lists what was asked, in order. */
export function fakeMpwHost(routes: Record<string, FakeRoute>) {
  const requests: FakeRequest[] = [];
  const waiting: Array<{ count: number; resolve: () => void }> = [];
  let cancelled = 0;
  const get: MpwUpdateGet = async (url, headers, signal) => {
    const request = { url: url.href, headers: { ...headers }, signal };
    requests.push(request);
    for (const waiter of waiting.splice(0)) if (requests.length >= waiter.count) waiter.resolve(); else waiting.push(waiter);
    const route = routes[url.href];
    const reply = typeof route === "function" ? await route(request) : route ?? { status: 404 };
    return responseOf(url.href, reply, () => { cancelled += 1; });
  };
  return {
    get, requests, routes,
    get cancelled() { return cancelled; },
    /** Resolves once `count` requests have been made: a test waits for a request instead of for time. */
    asked(count: number): Promise<void> {
      return requests.length >= count ? Promise.resolve() : new Promise<void>((resolve) => { waiting.push({ count, resolve }); });
    },
  };
}

/** The two files of a release as a host serves them. With an `etag` the channel answers 304 to a matching If-None-Match. */
export function serveMpwRelease(release: Pick<MpwFixtureRelease, "channelText" | "payloadText" | "pin">, { etag }: { etag?: string } = {}): Record<string, FakeRoute> {
  return {
    [CHANNEL_URL]: (request) => (etag !== undefined && request.headers["If-None-Match"] === etag
      ? { status: 304, headers: { etag } } : { body: release.channelText, headers: etag === undefined ? {} : { ETag: etag } }),
    [payloadUrlOf(release.pin.version)]: { body: release.payloadText },
  };
}

/** A request that never answers and ignores its signal: what a time limit has to end on its own. */
export const neverAnswers: FakeRoute = () => new Promise<FakeReply>(() => undefined);

/**
 * The release with its payload file rewritten and the pointer signed again for it, so the signature and the payload hash
 * still hold: what a release key holder (or a broken release script) could publish, and the checks after the hash must refuse.
 */
export function withPayload(release: MpwFixtureRelease, change: (payload: { manifest: string; files: Record<string, string> }) => unknown, key = KEY_A): MpwFixtureRelease {
  const payload = JSON.parse(release.payloadText) as { manifest: string; files: Record<string, string> };
  const changed = change(payload) ?? payload;
  const payloadText = typeof changed === "string" ? changed : JSON.stringify(changed);
  const pointer = { ...release.pointer, payloadSha256: createHash("sha256").update(payloadText).digest("hex") };
  return { ...release, pointer, payloadText, channelText: signMpwChannel(pointer, key) };
}

export interface ManualTimer { readonly run: () => void; readonly ms: number; cleared: boolean; fired: boolean }

/** Timers that only run when the test says so. `fire(ms)` runs the pending ones set for that delay and tells how many. */
export function manualScheduler() {
  const timers: ManualTimer[] = [];
  const scheduler: MpwUpdateScheduler = {
    setTimeout(run, ms) { const timer: ManualTimer = { run, ms, cleared: false, fired: false }; timers.push(timer); return timer; },
    clearTimeout(handle) { (handle as ManualTimer).cleared = true; },
  };
  return {
    ...scheduler, timers,
    pending: (): number[] => timers.filter((timer) => !timer.cleared && !timer.fired).map((timer) => timer.ms),
    fire(ms: number): number {
      const due = timers.filter((timer) => timer.ms === ms && !timer.cleared && !timer.fired);
      for (const timer of due) { timer.fired = true; timer.run(); }
      return due.length;
    },
  };
}

/** Every path under a folder with its content: equal snapshots mean nothing was written, removed or changed. */
export function treeSnapshot(dir: string): string[] {
  return (readdirSync(dir, { recursive: true, withFileTypes: true }) as Dirent[])
    .map((entry) => `${join(entry.parentPath, entry.name)}${entry.isFile() ? `=${readFileSync(join(entry.parentPath, entry.name), "hex")}` : "/"}`).sort();
}

/**
 * Runs `use` with a stand-in for the user's Claude Code where the lane looks for it. The stand-in is never run: a file
 * named after a supported version with a Mach-O header. The lane exists on macOS only, so callers skip elsewhere.
 */
export async function withStandInClaudeCli<T>(dir: string, use: () => Promise<T>): Promise<T> {
  const cli = join(mkdtempSync(join(dir, "cli-")), "2.1.295");
  writeFileSync(cli, Buffer.from("cffaedfe00000000", "hex"), { mode: 0o700 });
  const saved = process.env.IMGGEN2_MPW_CLAUDE_CLI;
  process.env.IMGGEN2_MPW_CLAUDE_CLI = cli;
  try { return await use(); } finally {
    if (saved === undefined) delete process.env.IMGGEN2_MPW_CLAUDE_CLI; else process.env.IMGGEN2_MPW_CLAUDE_CLI = saved;
  }
}
