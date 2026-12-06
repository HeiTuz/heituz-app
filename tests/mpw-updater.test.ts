import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { verifyMpwBundle } from "../lib/mpw/bundle.ts";
import { resolveStartupMpwSource } from "../lib/mpw/startup.ts";
import { EMPTY_MPW_STATE, mpwStatePath, mpwUpdateDir, mpwVersionDirName, mpwVersionRoot, readMpwState, writeMpwState, type MpwUpdateState } from "../lib/mpw/update-state.ts";
import { defaultMpwUpdateGet } from "../lib/mpw/update-transport.ts";
import { createMpwUpdater, MPW_UPDATE_DELAY_MS, type MpwUpdaterOptions } from "../lib/mpw/updater.ts";
import { buildMpwFixtureRelease, installMpwFixtureRelease, KEY_A, KEY_B, KEY_C, signMpwChannel } from "./_mpwChannelFixture.mjs";
import { CHANNEL_URL, fakeMpwHost, manualScheduler, neverAnswers, payloadUrlOf, serveMpwRelease, SHIPPED_FIXTURE_VERSION, STALL, treeSnapshot, withPayload,
  writeShippedMpwFixture, type FakeReply, type FakeRoute } from "./_mpwUpdateHarness.ts";

/**
 * The check for a newer MPW (lib/mpw/updater.ts), with the host, the timers and the clock handed in: no socket is opened
 * and no time passes. A release is noted as waiting only when everything about it checks out; every other end leaves the
 * releases the state names as they were, removes the staging folder and never throws.
 */

const work = realpathSync(mkdtempSync(join(tmpdir(), "imggen2-mpw-updater-")));
after(() => rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
let counter = 0;
const freshConfigDir = () => join(work, `config-${counter++}`);
const NOW = Date.parse("2026-11-10T03:00:00.000Z");
const AT = "2026-11-10T03:00:00.000Z";
const UA = { "User-Agent": "HeiTuz" };
type Host = ReturnType<typeof fakeMpwHost>;
// A stand-in shipped payload of a fixed version: which release counts as newer does not move when the pin in code does.
const SHIPPED = await writeShippedMpwFixture(join(work, "shipped"));

function updaterFor(configDir: string, host: Host, options: Partial<MpwUpdaterOptions> = {}) {
  const scheduler = manualScheduler();
  const updater = createMpwUpdater({ enabled: true, configDir, keys: [KEY_A.trusted], bundled: SHIPPED, get: host.get, scheduler, now: () => NOW, env: {}, ...options });
  return { updater, scheduler };
}
const asked = (host: Host) => host.requests.map((request) => request.url);
const entries = (dir: string) => (existsSync(dir) ? readdirSync(dir).sort() : []);
const versionDirs = (configDir: string) => entries(join(mpwUpdateDir(configDir), "versions"));
const leftovers = (configDir: string) => entries(mpwUpdateDir(configDir)).filter((name) => name !== "state.json" && name !== "versions");

/** A check that must end without a new release: the named releases and the ETag stay, one line says why, nothing else is left. */
async function refused(routes: Record<string, FakeRoute>, outcome: string, requests: number, before: MpwUpdateState = EMPTY_MPW_STATE, why = outcome) {
  const configDir = freshConfigDir();
  if (before !== EMPTY_MPW_STATE) await writeMpwState(configDir, before);
  const kept = versionDirs(configDir);
  const host = fakeMpwHost(routes);
  const { updater, scheduler } = updaterFor(configDir, host);
  const result = await updater.check();
  assert.equal(result.outcome, outcome, why);
  assert.equal(host.requests.length, requests, `${why}: requests`);
  const state = await readMpwState(configDir);
  assert.deepEqual({ ...state, lastCheck: null }, { ...before, lastCheck: null }, `${why}: the releases and the ETag are as they were`);
  assert.deepEqual({ at: state.lastCheck?.at, outcome: state.lastCheck?.outcome }, { at: AT, outcome }, why);
  assert.deepEqual(leftovers(configDir), [], `${why}: no staging folder stays`);
  assert.deepEqual(versionDirs(configDir), kept, `${why}: no release was added`);
  assert.deepEqual(scheduler.pending(), [], `${why}: no timer stays`);
  return { configDir, result, host };
}

describe("the check for a newer MPW", () => {
  it("fetches a newer signed release, checks it and notes it as waiting", async () => {
    const configDir = freshConfigDir();
    const release = buildMpwFixtureRelease({ version: "3.4.3" });
    const host = fakeMpwHost(serveMpwRelease(release, { etag: '"v1"' }));
    const { updater, scheduler } = updaterFor(configDir, host);

    assert.deepEqual(await updater.check(), { outcome: "staged", detail: "3.4.3", pending: release.pin });
    // Two plain GETs: no query, no cookie, no credential, and no condition while there is no saved ETag.
    assert.deepEqual(host.requests.map((request) => [request.url, request.headers]), [[CHANNEL_URL, UA], [payloadUrlOf("3.4.3"), UA]]);
    assert.deepEqual(await readMpwState(configDir), { ...EMPTY_MPW_STATE, pending: release.pin, etag: '"v1"', floor: "3.4.3", lastCheck: { at: AT, outcome: "staged", detail: "3.4.3" } });
    assert.deepEqual(entries(mpwUpdateDir(configDir)), ["state.json", "versions"]);
    assert.deepEqual(versionDirs(configDir), [mpwVersionDirName(release.pin)]);
    const root = mpwVersionRoot(configDir, release.pin);
    assert.equal(readFileSync(join(root, "channel.json"), "utf8"), release.channelText, "the signed file is kept for the checks at the next start");
    assert.equal((await verifyMpwBundle({ root, pin: release.pin })).files.size, Object.keys(release.files).length);
    assert.deepEqual(scheduler.pending(), []);
  });

  it("writes nothing at all when the channel file has not changed", async () => {
    const configDir = freshConfigDir();
    const waiting = await installMpwFixtureRelease(configDir, { version: "3.4.3" });
    await writeMpwState(configDir, { ...EMPTY_MPW_STATE, pending: waiting.pin, etag: '"v1"', lastCheck: { at: "2026-11-09T00:00:00.000Z", outcome: "staged" } });
    const before = treeSnapshot(configDir);
    const host = fakeMpwHost(serveMpwRelease(waiting, { etag: '"v1"' }));
    assert.deepEqual(await updaterFor(configDir, host).updater.check(), { outcome: "not-modified" });
    assert.deepEqual(host.requests.map((request) => [request.url, request.headers]), [[CHANNEL_URL, { ...UA, "If-None-Match": '"v1"' }]]);
    assert.deepEqual(treeSnapshot(configDir), before, "not even the time of the check");
  });

  it("tells how each check it made ended, the one that wrote nothing included, and stays silent when it made none", async () => {
    const told: Array<{ at: string; outcome: string }> = [];
    const onCheck = (check: { at: string; outcome: string }) => { told.push(check); };
    const unchanged = freshConfigDir();
    const waiting = await installMpwFixtureRelease(unchanged, { version: "3.4.3" });
    await writeMpwState(unchanged, { ...EMPTY_MPW_STATE, pending: waiting.pin, etag: '"v1"' });
    await updaterFor(unchanged, fakeMpwHost(serveMpwRelease(waiting, { etag: '"v1"' })), { onCheck }).updater.check();
    await updaterFor(freshConfigDir(), fakeMpwHost(serveMpwRelease(buildMpwFixtureRelease({ version: "3.4.3" }))), { onCheck }).updater.check();
    const failed = await updaterFor(freshConfigDir(), fakeMpwHost({}), { onCheck }).updater.check();
    assert.notEqual(failed.outcome, "staged");
    assert.deepEqual(told, [{ at: AT, outcome: "not-modified" }, { at: AT, outcome: "staged" }, { at: AT, outcome: failed.outcome }]);

    // Off and without a key no check is made, so there is none to tell of.
    const host = fakeMpwHost({});
    assert.deepEqual(await updaterFor(freshConfigDir(), host, { onCheck, enabled: false }).updater.check(), { outcome: "disabled" });
    assert.deepEqual(await updaterFor(freshConfigDir(), host, { onCheck, keys: [] }).updater.check(), { outcome: "no-keys" });
    assert.deepEqual([told.length, host.requests.length], [3, 0]);

    // A listener that throws does not fail the check.
    const release = buildMpwFixtureRelease({ version: "3.4.3" });
    const result = await updaterFor(freshConfigDir(), fakeMpwHost(serveMpwRelease(release)), { onCheck: () => { throw new Error("listener"); } }).updater.check();
    assert.deepEqual(result, { outcome: "staged", detail: "3.4.3", pending: release.pin });
  });

  it("keeps the ETag only with a release this install has", async () => {
    // The channel names the release that already waits: nothing is fetched, and the next check can be answered with 304.
    const held = freshConfigDir();
    const waiting = await installMpwFixtureRelease(held, { version: "3.4.3" });
    await writeMpwState(held, { ...EMPTY_MPW_STATE, pending: waiting.pin });
    const host = fakeMpwHost(serveMpwRelease(waiting, { etag: 'W/"v2"' }));
    assert.deepEqual(await updaterFor(held, host).updater.check(), { outcome: "current", detail: "3.4.3" });
    assert.deepEqual(asked(host), [CHANNEL_URL]);
    assert.deepEqual(await readMpwState(held), { ...EMPTY_MPW_STATE, pending: waiting.pin, etag: 'W/"v2"', lastCheck: { at: AT, outcome: "current", detail: "3.4.3" } });
    assert.deepEqual(leftovers(held), []);

    // A release this build cannot take is asked about again at the next start: an app update may be what makes it usable.
    const later = buildMpwFixtureRelease({ version: "3.5.0", pointer: { loader: 2 } });
    const { configDir } = await refused(serveMpwRelease(later, { etag: '"v3"' }), "version-loader", 1);
    assert.equal((await readMpwState(configDir)).etag, null);

    // An ETag that is not one is not kept, so it is never sent back.
    const odd = freshConfigDir();
    const release = buildMpwFixtureRelease({ version: "3.4.3" });
    const oddHost = fakeMpwHost({ ...serveMpwRelease(release), [CHANNEL_URL]: { body: release.channelText, headers: { ETag: "v1\r\nX-Injected: 1" } } });
    assert.equal((await updaterFor(odd, oddHost).updater.check()).outcome, "staged");
    assert.equal((await readMpwState(odd)).etag, null);
  });

  it("does not keep the ETag of a channel that names the payload this build ships", async () => {
    // Nothing to fetch for this build. But the ETag would say so of this build only: another build over the same folder
    // (an older app put back from a backup) would be answered 304 for a release it does not have.
    const configDir = freshConfigDir();
    const release = buildMpwFixtureRelease({ version: "3.4.3" });
    const routes = serveMpwRelease(release, { etag: '"E"' });
    const shipsIt = fakeMpwHost(routes);
    assert.deepEqual(await updaterFor(configDir, shipsIt, { bundled: { root: SHIPPED.root, pin: release.pin } }).updater.check(), { outcome: "current", detail: "3.4.3" });
    assert.deepEqual({ ...(await readMpwState(configDir)), lastCheck: null }, EMPTY_MPW_STATE);
    const olderBuild = fakeMpwHost(routes);
    assert.equal((await updaterFor(configDir, olderBuild).updater.check()).outcome, "staged");
    assert.deepEqual(olderBuild.requests.map((request) => request.headers), [UA, UA]);

    // An ETag saved with no release beside it stands for nothing this install has, so it is not sent.
    const stale = freshConfigDir();
    await writeMpwState(stale, { ...EMPTY_MPW_STATE, etag: '"E"' });
    const host = fakeMpwHost(routes);
    assert.equal((await updaterFor(stale, host).updater.check()).outcome, "staged");
    assert.deepEqual(host.requests[0]!.headers, UA);
  });

  it("takes the shipped version with other content as the release the app already has", async () => {
    // The shipped manifest names its dist commit and the channel's cannot, so the same version never has the same hash.
    // That is not a conflict: nothing is fetched, nothing is written, and no failure is noted.
    const other = buildMpwFixtureRelease({ version: SHIPPED_FIXTURE_VERSION });
    assert.equal(other.pin.version, SHIPPED.pin.version);
    assert.notEqual(other.pin.manifestSha256, SHIPPED.pin.manifestSha256);
    // `refused` also checks the ETag is not kept (state stays as it was: none) and no folder or staging is left.
    const { host } = await refused(serveMpwRelease(other, { etag: '"S"' }), "current", 1, undefined, "the shipped version with other content");
    assert.deepEqual(asked(host), [CHANNEL_URL]);

    // With a release of its own held, the ETag saved for that one is left exactly as it was.
    const held = { ...EMPTY_MPW_STATE, pending: { version: "3.4.4", manifestSha256: "e".repeat(64) }, etag: '"held"', floor: "3.4.4" };
    await refused(serveMpwRelease(other, { etag: '"S"' }), "version-older", 1, held, "the shipped version below a waiting release");
  });

  it("takes over a new signature for a release it already has, so a key can be replaced without a gap", async () => {
    const configDir = freshConfigDir();
    const active = await installMpwFixtureRelease(configDir, { version: "3.4.3" });
    await writeMpwState(configDir, { ...EMPTY_MPW_STATE, active: active.pin, etag: '"old"' });
    // The same release, signed again with the key that is to replace the first.
    const resigned = buildMpwFixtureRelease({ version: "3.4.3", key: KEY_B });
    assert.deepEqual(resigned.pin, active.pin);
    const host = fakeMpwHost(serveMpwRelease(resigned, { etag: '"new"' }));
    assert.deepEqual(await updaterFor(configDir, host, { keys: [KEY_A.trusted, KEY_B.trusted] }).updater.check(), { outcome: "current", detail: "3.4.3" });
    assert.deepEqual(asked(host), [CHANNEL_URL]);
    assert.equal(readFileSync(join(active.root, "channel.json"), "utf8"), resigned.channelText);
    assert.deepEqual([leftovers(configDir), (await readMpwState(configDir)).etag], [[], '"new"']);
    await verifyMpwBundle({ root: active.root, pin: active.pin });
    // An app that trusts the new key only still starts with this release.
    const started = await resolveStartupMpwSource({ enabled: true, configDir, keys: [KEY_B.trusted], bundled: SHIPPED });
    assert.deepEqual([started.origin, started.source.root, started.dropped], ["updated", active.root, []]);
  });

  it("does not fetch a release below the highest one this install has held", async () => {
    // 3.4.5 was the active release and was dropped at a start; the channel is put back to the file once signed for 3.4.1.
    const before = { ...EMPTY_MPW_STATE, floor: "3.4.5" };
    await refused(serveMpwRelease(buildMpwFixtureRelease({ version: "3.4.1" }), { etag: '"341"' }), "version-older", 1, before);
    // 3.4.5 itself is fetched again.
    const configDir = freshConfigDir();
    await writeMpwState(configDir, before);
    const again = buildMpwFixtureRelease({ version: "3.4.5" });
    assert.equal((await updaterFor(configDir, fakeMpwHost(serveMpwRelease(again))).updater.check()).outcome, "staged");
    assert.deepEqual({ ...(await readMpwState(configDir)), lastCheck: null }, { ...EMPTY_MPW_STATE, pending: again.pin, floor: "3.4.5" });
  });

  it("asks nothing and writes nothing while the saved state cannot be read", async () => {
    const configDir = freshConfigDir();
    // A folder where the file is: reading fails with something other than "no such file".
    mkdirSync(mpwStatePath(configDir), { recursive: true });
    const before = treeSnapshot(configDir);
    const host = fakeMpwHost(serveMpwRelease(buildMpwFixtureRelease({ version: "3.4.3" })));
    assert.deepEqual(await updaterFor(configDir, host).updater.check(), { outcome: "storage", detail: "state-unreadable" });
    assert.equal(host.requests.length, 0);
    assert.deepEqual(treeSnapshot(configDir), before);
  });

  it("replaces a waiting release by a newer one, and leaves the active one alone", async () => {
    const configDir = freshConfigDir();
    const active = await installMpwFixtureRelease(configDir, { version: "3.4.1" });
    const waiting = await installMpwFixtureRelease(configDir, { version: "3.4.2" });
    await writeMpwState(configDir, { ...EMPTY_MPW_STATE, active: active.pin, pending: waiting.pin, etag: '"old"' });
    const release = buildMpwFixtureRelease({ version: "3.4.3" });
    const host = fakeMpwHost(serveMpwRelease(release, { etag: '"new"' }));
    assert.equal((await updaterFor(configDir, host).updater.check()).outcome, "staged");
    assert.equal(host.requests[0]!.headers["If-None-Match"], '"old"');
    assert.deepEqual({ ...(await readMpwState(configDir)), lastCheck: null }, { ...EMPTY_MPW_STATE, active: active.pin, pending: release.pin, etag: '"new"', floor: "3.4.3" });
    // The release that no longer waits is removed by the next start, not by a running server.
    assert.deepEqual(versionDirs(configDir), [active, waiting, release].map((entry) => mpwVersionDirName(entry.pin)));
  });

  it("ends without throwing, and changes no release, when the host cannot be reached or answers too late", async () => {
    const release = buildMpwFixtureRelease({ version: "3.4.3" });
    const routes = serveMpwRelease(release, { etag: '"v1"' });
    const down: FakeRoute = () => { throw Object.assign(new Error("connect ECONNREFUSED 203.0.113.1:443"), { code: "ECONNREFUSED" }); };
    const active = { ...EMPTY_MPW_STATE, active: { version: "3.4.2", manifestSha256: "d".repeat(64) }, etag: '"old"' };
    assert.deepEqual((await refused({ ...routes, [CHANNEL_URL]: down }, "channel-network", 1, active)).result, { outcome: "channel-network", detail: "ECONNREFUSED" });
    assert.equal((await refused({ ...routes, [payloadUrlOf("3.4.3")]: down }, "payload-network", 2, active)).result.detail, "ECONNREFUSED");
    await refused({ ...routes, [CHANNEL_URL]: { status: 404 } }, "channel-http", 1);
    await refused({ ...routes, [payloadUrlOf("3.4.3")]: { status: 500 } }, "payload-http", 2);
    // A redirect is an answer, not somewhere to go.
    await refused({ ...routes, [CHANNEL_URL]: { status: 302, headers: { Location: "https://example.test/channel.json" } } }, "channel-http", 1);
    await refused({ ...routes, [payloadUrlOf("3.4.3")]: { status: 301, headers: { Location: CHANNEL_URL } } }, "payload-http", 2);

    for (const [what, ms, at] of [["channel", 15_000, 1], ["payload", 60_000, 2]] as const) {
      for (const stuck of [neverAnswers, { body: ["{\"poi", STALL] }] as FakeRoute[]) {
        const configDir = freshConfigDir();
        const host = fakeMpwHost({ ...routes, [what === "channel" ? CHANNEL_URL : payloadUrlOf("3.4.3")]: stuck });
        const { updater, scheduler } = updaterFor(configDir, host);
        const check = updater.check();
        await host.asked(at);
        assert.deepEqual(scheduler.pending(), [ms], "one time limit, for the request that is out");
        assert.equal(scheduler.fire(ms), 1);
        assert.deepEqual(await check, { outcome: `${what}-timeout`, detail: `${ms} ms` });
        assert.equal(host.requests[at - 1]!.signal.aborted, true, "the request is aborted");
        assert.deepEqual(await readMpwState(configDir), { ...EMPTY_MPW_STATE, lastCheck: { at: AT, outcome: `${what}-timeout`, detail: `${ms} ms` } });
        assert.deepEqual([leftovers(configDir), versionDirs(configDir), scheduler.pending()], [[], [], []]);
      }
    }
  });

  it("refuses a file that is cut short, over its limit or not what the pointer names", async () => {
    const release = buildMpwFixtureRelease({ version: "3.4.3" });
    const routes = serveMpwRelease(release);
    const payload = payloadUrlOf("3.4.3");
    await refused({ ...routes, [CHANNEL_URL]: { body: release.channelText.slice(0, -20) } }, "channel-not-json", 1, undefined, "a channel file cut short");
    await refused({ ...routes, [payload]: { body: release.payloadText.slice(0, -1) } }, "payload-sha", 2, undefined, "a payload cut short");
    await refused({ ...routes, [payload]: { body: [release.payloadText.slice(0, 100), new Error("socket hang up")] } }, "payload-network", 2, undefined, "a payload whose stream breaks");
    await refused({ ...routes, [payload]: { body: `${release.payloadText} ` } }, "payload-sha", 2, undefined, "one more byte");
    await refused({ ...routes, [payload]: { body: "" } }, "payload-sha", 2, undefined, "an empty payload");

    await refused({ ...routes, [CHANNEL_URL]: { body: [release.channelText, " ".repeat(64 << 10)] } }, "channel-too-large", 1, undefined, "a channel file over 64 KiB");
    await refused({ ...routes, [payload]: { body: release.payloadText, headers: { "Content-Length": String((24 << 20) + 1) } } }, "payload-too-large", 2, undefined, "a payload declared over 24 MiB");

    // Signed for other bytes than the host serves.
    const otherBytes = buildMpwFixtureRelease({ version: "3.4.3", pointer: { payloadSha256: "0".repeat(64) } });
    await refused(serveMpwRelease(otherBytes), "payload-sha", 2);
    // The payload file is the signed one, but the manifest in it is not the one the pointer pins.
    const otherManifest = withPayload(release, (file) => { file.manifest = file.manifest.replace("\"license\": \"MIT\"", "\"license\":  \"MIT\""); });
    await refused(serveMpwRelease(otherManifest), "payload-manifest-sha", 2);
    for (const [why, change] of [
      ["not JSON", () => "{\"manifest\":"], ["an array", () => "[]"],
      ["a field too many", (file: Record<string, unknown>) => ({ ...file, run: "now" })], ["no files", (file: Record<string, unknown>) => ({ manifest: file.manifest })],
      ["a file that is not base64", (file: { files: Record<string, string> }) => { file.files.LICENSE = "not base64!"; }],
      ["a file that is not text", (file: { files: Record<string, unknown> }) => { file.files.LICENSE = 7; }],
    ] as Array<[string, Parameters<typeof withPayload>[1]]>) {
      await refused(serveMpwRelease(withPayload(release, change)), "payload-form", 2, undefined, why);
    }
  });

  it("writes no file a payload names outside the plugin directory or that the app does not read", async () => {
    const release = buildMpwFixtureRelease({ version: "3.4.3" });
    const outside = join(work, "absolute-escape.md");
    const paths = ["../escape.md", "../../../escape.md", "skills/mpw/../../../escape.md", outside, "/etc/imggen2-escape.md", "skills\\mpw\\x.md",
      "skills/mpw/references/run.sh", "skills/mpw/references/tool.mjs", "skills/mpw/references/.hidden.md", "README.md", "hooks/hooks.json", ".mcp.json"];
    for (const path of paths) {
      // In the payload file only, beside a manifest that does not list it.
      const extra = withPayload(release, (file) => { file.files[path] = Buffer.from("ESCAPED").toString("base64"); });
      const { configDir, result } = await refused(serveMpwRelease(extra), "payload-refused", 2, undefined, path);
      assert.equal(result.detail, "a file is outside what a payload may hold", path);
      for (const place of [outside, join(configDir, "escape.md"), join(configDir, "mpw", "escape.md"), join(work, "escape.md")]) assert.equal(existsSync(place), false, `${path}: ${place}`);
    }
    // Listed in the manifest as well: still refused before anything is written.
    for (const path of ["skills/mpw/references/run.sh", "skills/mpw/references/x.html"]) {
      await refused(serveMpwRelease(buildMpwFixtureRelease({ version: "3.4.3", files: { [path]: "exit 0" } })), "payload-refused", 2, undefined, path);
    }
    const many = withPayload(release, (file) => { for (let index = 0; index <= 1000; index += 1) file.files[`skills/mpw/references/n/${index}.md`] = ""; });
    assert.equal((await refused(serveMpwRelease(many), "payload-refused", 2)).result.detail, "too many files");
    const partial = withPayload(release, (file) => { delete file.files["skills/mpw/LICENSE"]; });
    assert.equal((await refused(serveMpwRelease(partial), "payload-refused", 2)).result.detail, "payload lacks skills/mpw/LICENSE");
  });

  it("refuses a signed release this build cannot work with, and keeps the active one", async () => {
    const cases: Array<[string, Record<string, string>, string]> = [
      ["headings the server loader no longer finds", { "skills/mpw/references/image/surface-contracts.md": "## A new layout\nno section this build cuts by" }, "compat-loader"],
      ["a kernel without its heading", { "skills/mpw/SKILL.md": "---\nversion: \"3.4.3\"\n---\n## Something else" }, "compat-loader"],
      ["a plugin that is not MPW", { ".claude-plugin/plugin.json": JSON.stringify({ name: "other", version: "3.4.3", license: "MIT" }) }, "compat-bundle"],
      ["a plugin of another version", { ".codex-plugin/plugin.json": JSON.stringify({ name: "mpw", version: "3.4.4", license: "MIT" }) }, "compat-bundle"],
      ["a skills folder the Claude lane does not take", { ".claude-plugin/plugin.json": JSON.stringify({ name: "mpw", version: "3.4.3", license: "MIT", skills: "./elsewhere/" }) }, "compat-claude"],
    ];
    for (const [why, files, outcome] of cases) {
      const configDir = freshConfigDir();
      const active = await installMpwFixtureRelease(configDir, { version: "3.4.2" });
      const before = { ...EMPTY_MPW_STATE, active: active.pin, etag: '"old"' };
      await writeMpwState(configDir, before);
      const activeFiles = treeSnapshot(active.root);
      const host = fakeMpwHost(serveMpwRelease(buildMpwFixtureRelease({ version: "3.4.3", files }), { etag: '"new"' }));
      assert.equal((await updaterFor(configDir, host).updater.check()).outcome, outcome, why);
      assert.deepEqual({ ...(await readMpwState(configDir)), lastCheck: null }, before, why);
      assert.equal((await readMpwState(configDir)).lastCheck?.outcome, outcome, why);
      assert.deepEqual([leftovers(configDir), versionDirs(configDir)], [[], [mpwVersionDirName(active.pin)]], why);
      assert.deepEqual(treeSnapshot(active.root), activeFiles, why);
    }
    // A manifest that does not describe the files beside it.
    const release = buildMpwFixtureRelease({ version: "3.4.3" });
    const edited = withPayload(release, (file) => { file.files["skills/mpw/SKILL.md"] = Buffer.from("edited").toString("base64"); });
    await refused(serveMpwRelease(edited), "compat-bundle", 2);
  });

  it("refuses a channel file no trusted key signed, or that names no release this install may take, before any payload is asked for", async () => {
    const release = buildMpwFixtureRelease({ version: "3.4.3" });
    const channel = (channelText: string) => ({ ...serveMpwRelease(release), [CHANNEL_URL]: { body: channelText } });
    const bit = Buffer.from(release.channelText);
    bit[release.channelText.indexOf("3.4.3")]! ^= 1;
    const cases: Array<[string, Record<string, FakeRoute>, string]> = [
      ["another key under its own id", channel(signMpwChannel(release.pointer, KEY_C)), "channel-unknown-kid"],
      ["a key that was removed", channel(signMpwChannel(release.pointer, KEY_B)), "channel-unknown-kid"],
      ["another key under a trusted id", channel(signMpwChannel(release.pointer, KEY_C, { kid: "test-a" })), "channel-signature"],
      ["one bit of the pointer changed", channel(bit.toString("utf8")), "channel-signature"],
      ["a signature that is not one", channel(JSON.stringify({ ...JSON.parse(release.channelText), sig: "AAAA" })), "channel-signature"],
      ["a field too many", channel(JSON.stringify({ ...JSON.parse(release.channelText), next: "3.4.4" })), "channel-envelope"],
      ["a signed pointer without a field", channel(signMpwChannel({ ...release.pointer, sourceCommit: undefined })), "channel-pointer"],
      ["a prerelease", serveMpwRelease(buildMpwFixtureRelease({ version: "3.4.3", pointer: { version: "3.4.3-rc1", distTag: "mpw-plugin-v3.4.3-rc1" } })), "channel-pointer"],
      // Served with an ETag: the one of a release this install did not take must not be kept (`refused` compares the state).
      ["an older release", serveMpwRelease(buildMpwFixtureRelease({ version: "3.3.12" }), { etag: '"older"' }), "version-older"],
      ["the next major", serveMpwRelease(buildMpwFixtureRelease({ version: "4.0.0" })), "version-major"],
    ];
    for (const [why, routes, outcome] of cases) await refused(routes, outcome, 1, undefined, why);

    // Lower than, or other content than, what already waits.
    const waiting = { ...EMPTY_MPW_STATE, pending: { version: "3.4.3", manifestSha256: "e".repeat(64) }, etag: '"held"' };
    await refused(serveMpwRelease(buildMpwFixtureRelease({ version: "3.4.2" }), { etag: '"older"' }), "version-older", 1, waiting);
    await refused(serveMpwRelease(release), "version-same-version-different-sha", 1, waiting);

    // While this check was fetching 3.4.3, another run noted 3.4.4 as waiting: 3.4.3 is not noted, and its ETag is not kept.
    const raced = freshConfigDir();
    const ahead = { ...EMPTY_MPW_STATE, pending: { version: "3.4.4", manifestSha256: "e".repeat(64) }, etag: '"344"', floor: "3.4.4" };
    const routes = serveMpwRelease(release, { etag: '"343"' });
    const payload = routes[payloadUrlOf("3.4.3")] as FakeReply;
    const host = fakeMpwHost({ ...routes, [payloadUrlOf("3.4.3")]: async () => { await writeMpwState(raced, ahead); return payload; } });
    assert.deepEqual(await updaterFor(raced, host).updater.check(), { outcome: "version-older", detail: "3.4.3" });
    assert.deepEqual({ ...(await readMpwState(raced)), lastCheck: null }, ahead);
  });

  it("is not disturbed by what a stopped run left in the folder", async () => {
    const configDir = freshConfigDir();
    const base = mpwUpdateDir(configDir);
    const half = await installMpwFixtureRelease(join(work, `half-${counter++}`), { version: "3.4.3" });
    mkdirSync(base, { recursive: true });
    cpSync(half.root, join(base, "staging-0123456789abcdef"), { recursive: true });
    rmSync(join(base, "staging-0123456789abcdef", "plugin", "LICENSE"));
    writeFileSync(join(base, "state.json.4242.half.tmp"), "{\"active\":");
    const release = buildMpwFixtureRelease({ version: "3.4.3" });
    const host = fakeMpwHost(serveMpwRelease(release));
    assert.equal((await updaterFor(configDir, host).updater.check()).outcome, "staged");
    assert.deepEqual((await readMpwState(configDir)).pending, release.pin);
    // The leftovers are not this run's to remove: a server start does that once they are old.
    assert.deepEqual(leftovers(configDir), ["staging-0123456789abcdef", "state.json.4242.half.tmp"]);
    await verifyMpwBundle({ root: mpwVersionRoot(configDir, release.pin), pin: release.pin });
  });

  it("leaves one whole release and a valid state when two updaters work in the same folder at once", async () => {
    const configDir = freshConfigDir();
    const release = buildMpwFixtureRelease({ version: "3.4.3" });
    const hosts = [fakeMpwHost(serveMpwRelease(release, { etag: '"v1"' })), fakeMpwHost(serveMpwRelease(release, { etag: '"v1"' }))];
    const results = await Promise.all(hosts.map((host) => updaterFor(configDir, host).updater.check()));
    assert.deepEqual(results.map((result) => result.outcome).sort(), ["current", "staged"], "one notes the release, the other finds it noted");
    assert.deepEqual(hosts.map((host) => host.requests.length), [2, 2]);
    assert.deepEqual({ ...(await readMpwState(configDir)), lastCheck: null }, { ...EMPTY_MPW_STATE, pending: release.pin, etag: '"v1"', floor: "3.4.3" });
    assert.deepEqual([entries(mpwUpdateDir(configDir)), versionDirs(configDir)], [["state.json", "versions"], [mpwVersionDirName(release.pin)]]);
    const root = mpwVersionRoot(configDir, release.pin);
    await verifyMpwBundle({ root, pin: release.pin });
    assert.equal(readFileSync(join(root, "channel.json"), "utf8"), release.channelText);

    // One updater asked twice at once runs one check.
    const single = fakeMpwHost(serveMpwRelease(release));
    const { updater } = updaterFor(freshConfigDir(), single);
    const [first, second] = await Promise.all([updater.check(), updater.check()]);
    assert.equal(first, second);
    assert.equal(single.requests.length, 2);
  });
});

describe("when the MPW check runs", () => {
  it("is once, a few seconds after start, and can be stopped", async () => {
    const configDir = freshConfigDir();
    const release = buildMpwFixtureRelease({ version: "3.4.3" });
    const host = fakeMpwHost(serveMpwRelease(release));
    const { updater, scheduler } = updaterFor(configDir, host);
    const stop = updater.start();
    assert.deepEqual(scheduler.pending(), [MPW_UPDATE_DELAY_MS]);
    assert.equal(MPW_UPDATE_DELAY_MS, 3000);
    assert.deepEqual([host.requests.length, existsSync(configDir)], [0, false], "nothing happens until the timer fires");
    assert.equal(scheduler.fire(MPW_UPDATE_DELAY_MS), 1);
    // The run the timer began is the one this call joins.
    assert.equal((await updater.check()).outcome, "staged");
    assert.equal(host.requests.length, 2);
    assert.deepEqual(scheduler.pending(), [], "no second check is scheduled");
    stop();

    const cancelled = fakeMpwHost(serveMpwRelease(release));
    const before = updaterFor(freshConfigDir(), cancelled);
    before.updater.start()();
    assert.deepEqual([before.scheduler.pending(), before.scheduler.fire(MPW_UPDATE_DELAY_MS), cancelled.requests.length], [[], 0, 0]);

    // Stopped while a request is out: aborted, and a server that is shutting down writes nothing.
    const shutdown = freshConfigDir();
    const slow = fakeMpwHost({ [CHANNEL_URL]: neverAnswers });
    const told: unknown[] = [];
    const running = updaterFor(shutdown, slow, { onCheck: (check) => { told.push(check); } });
    const stopRunning = running.updater.start();
    running.scheduler.fire(MPW_UPDATE_DELAY_MS);
    const check = running.updater.check();
    await slow.asked(1);
    stopRunning();
    assert.deepEqual(await check, { outcome: "stopped" });
    assert.deepEqual([slow.requests[0]!.signal.aborted, existsSync(mpwUpdateDir(shutdown)), running.scheduler.pending()], [true, false, []]);
    assert.deepEqual(told, [], "a check that was stopped did not end");
  });

  it("makes no request and writes nothing while updates are off, in the offline preview, or while the app has no key", async () => {
    const release = buildMpwFixtureRelease({ version: "3.4.3" });
    const cases: Array<[string, Partial<MpwUpdaterOptions>, string]> = [
      ["off", { enabled: false }, "disabled"],
      ["the offline preview", { env: { IMGGEN2_OFFLINE_PREVIEW: "1" } }, "disabled"],
      ["no config folder", { configDir: "" }, "disabled"],
      ["no key", { keys: [] }, "no-keys"],
      // The app's own list, which is empty until a release key exists.
      ["the shipped key list", { keys: undefined }, "no-keys"],
    ];
    for (const [why, options, outcome] of cases) {
      const configDir = freshConfigDir();
      const waiting = await installMpwFixtureRelease(configDir, { version: "3.4.2" });
      await writeMpwState(configDir, { ...EMPTY_MPW_STATE, pending: waiting.pin, etag: '"old"' });
      const before = treeSnapshot(configDir);
      const host = fakeMpwHost(serveMpwRelease(release));
      const { updater, scheduler } = updaterFor(configDir, host, options);
      const stop = updater.start();
      assert.deepEqual(scheduler.timers, [], `${why}: no timer`);
      assert.deepEqual(await updater.check(), { outcome }, why);
      stop();
      assert.equal(host.requests.length, 0, `${why}: no request`);
      assert.deepEqual(treeSnapshot(configDir), before, `${why}: nothing written`);
    }
  });

  it("asks only its one https host when no transport is handed in", async () => {
    const signal = new AbortController().signal;
    for (const url of ["http://raw.githubusercontent.com/HeiTuz/MPW/dist/imggen2/channel.json", "https://example.test/HeiTuz/MPW/dist/imggen2/channel.json",
      `${CHANNEL_URL}?ref=main`, "https://user:secret@raw.githubusercontent.com/HeiTuz/MPW/dist/imggen2/channel.json", "https://raw.githubusercontent.com:8443/x",
      "https://127.0.0.1/HeiTuz/MPW/dist/imggen2/channel.json", "file:///etc/hosts"]) {
      await assert.rejects(defaultMpwUpdateGet(new URL(url), UA, signal), { name: "MpwUpdateFailure", outcome: "destination-refused" }, url);
    }
  });
});
