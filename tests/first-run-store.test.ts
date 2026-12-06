import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { readFirstRunInitial, useFirstRunStore } from "../ui/src/store/firstRunStore.ts";
import { ONBOARDING_DISMISSED_STORAGE_KEY } from "../ui/src/store/persistenceRegistry.ts";
import { accountStatusOf, onboardingShouldOpen, type FirstRunState } from "../ui/src/lib/accountStatus.ts";

/**
 * The first-run welcome's state (ui/src/store/firstRunStore.ts): the old "1" is `skippedForever`, "later" is the only thing written,
 * choosing an account writes nothing, and every other state is memory. The device storage is a stand-in for each case.
 */

interface Device { readonly reads: string[]; readonly writes: Array<[string, string]> }
const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
afterEach(() => {
  if (original) Object.defineProperty(globalThis, "localStorage", original);
  else Reflect.deleteProperty(globalThis, "localStorage");
});

function install(storage: unknown): void {
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
}

/** A device with the given contents. `throwOn` makes that call fail, as a blocked or full store does. */
function device(contents: Record<string, string>, throwOn: "get" | "set" | null = null): Device {
  const log: Device = { reads: [], writes: [] };
  install({
    getItem(key: string) { log.reads.push(key); if (throwOn === "get") throw new Error("blocked"); return contents[key] ?? null; },
    setItem(key: string, value: string) { log.writes.push([key, value]); if (throwOn === "set") throw new Error("full"); contents[key] = value; },
  });
  return log;
}

/** A fresh page load on the current device: the store starts from what the device says. */
function load(): ReturnType<typeof useFirstRunStore.getState> {
  useFirstRunStore.setState({ firstRun: readFirstRunInitial() });
  return useFirstRunStore.getState();
}
const state = () => useFirstRunStore.getState().firstRun;

test("the old skip ('1', also from those who once chose an account) reads as skippedForever; anything else is unknown", () => {
  device({ [ONBOARDING_DISMISSED_STORAGE_KEY]: "1" });
  assert.equal(load().firstRun, "skippedForever");
  for (const other of [{}, { [ONBOARDING_DISMISSED_STORAGE_KEY]: "0" }, { [ONBOARDING_DISMISSED_STORAGE_KEY]: "true" }, { [ONBOARDING_DISMISSED_STORAGE_KEY]: "" }]) {
    device(other);
    assert.equal(load().firstRun, "unknown", JSON.stringify(other));
  }
});

test("choosing an account writes no key; skipping for this session writes none either", () => {
  const log = device({});
  const store = load();
  store.startConnecting();
  assert.equal(state(), "connecting");
  store.noteConnectAbandoned();
  assert.equal(state(), "skippedSession");
  load().skipSession();
  assert.equal(state(), "skippedSession");
  assert.deepEqual(log.writes, [], "memory only");
});

test("'later' is the one write: the old key with '1'; it holds against a later session skip", () => {
  const log = device({});
  const store = load();
  store.skipForever();
  assert.equal(state(), "skippedForever");
  assert.deepEqual(log.writes, [[ONBOARDING_DISMISSED_STORAGE_KEY, "1"]]);
  store.skipSession();
  assert.equal(state(), "skippedForever", "Escape after 'later' changes nothing");
  assert.equal(load().firstRun, "skippedForever", "and the next page load agrees");
});

test("connecting goes to connected when the account comes up, or to skippedSession when it is given up; only from connecting", () => {
  device({});
  load().startConnecting();
  useFirstRunStore.getState().noteConnected();
  assert.equal(state(), "connected");
  useFirstRunStore.getState().noteConnectAbandoned();
  assert.equal(state(), "connected", "an abandoned login after the connection came up changes nothing");
  load().noteConnected();
  assert.equal(state(), "unknown", "a connection nobody asked for is not part of the welcome");
  useFirstRunStore.getState().noteConnectAbandoned();
  assert.equal(state(), "unknown");
  useFirstRunStore.getState().startConnecting();
  useFirstRunStore.getState().startConnecting();
  assert.equal(state(), "connecting");
});

test("a store that cannot be read or written does not break the welcome", () => {
  device({}, "get");
  assert.equal(load().firstRun, "unknown");
  const log = device({}, "set");
  load().skipForever();
  assert.equal(state(), "skippedForever", "the skip holds for this page load");
  assert.deepEqual(log.writes, [[ONBOARDING_DISMISSED_STORAGE_KEY, "1"]]);
  Reflect.deleteProperty(globalThis, "localStorage");
  assert.equal(load().firstRun, "unknown", "no storage at all (server render, a blocked window)");
  load().skipForever();
  assert.equal(state(), "skippedForever");
});

/** The status of a page where nothing is signed in anywhere and every read has answered: the case the welcome is for. */
const SIGNED_OUT_STATUS = (firstRun: FirstRunState) => accountStatusOf({
  oauth: { status: "auth_required", models: [] } as never,
  grok: { status: "offline", reason: "login_required" } as never,
  keyStatus: { gemini: { configured: false }, vertex: { configured: false } } as never,
  credit: null, firstRun,
});

test("the welcome opens only while the first run is undecided, whatever the device remembered before", () => {
  const modals = { settingsOpen: false, anyModalOpen: false };
  device({});
  assert.equal(onboardingShouldOpen(SIGNED_OUT_STATUS(load().firstRun), modals), true, "a first page load");
  load().skipForever();
  device({ [ONBOARDING_DISMISSED_STORAGE_KEY]: "1" });
  assert.equal(onboardingShouldOpen(SIGNED_OUT_STATUS(load().firstRun), modals), false, "'later' holds after a reload");
  device({});
  load().skipSession();
  assert.equal(onboardingShouldOpen(SIGNED_OUT_STATUS(state()), modals), false, "Escape holds for the page load");
  assert.equal(onboardingShouldOpen(SIGNED_OUT_STATUS(load().firstRun), modals), true, "and is gone with it");
  load().startConnecting();
  assert.equal(onboardingShouldOpen(SIGNED_OUT_STATUS(state()), modals), false, "choosing an account closes it");
});

test("the card after a first connection is used once and writes nothing", () => {
  const log = device({});
  const store = load();
  assert.equal(store.nextStepDone, false);
  store.startConnecting();
  useFirstRunStore.getState().noteConnected();
  assert.equal(useFirstRunStore.getState().nextStepDone, false, "connecting does not use it up");
  useFirstRunStore.getState().finishNextStep();
  assert.equal(useFirstRunStore.getState().nextStepDone, true);
  assert.equal(state(), "connected", "the connection itself stays");
  assert.deepEqual(log.writes, [], "memory only");
});

test("F1c: an account that comes up after this page load read 'not connected' is a first connection, whichever way it was made", () => {
  device({});
  load().noteImageState("checking");
  useFirstRunStore.getState().noteImageState("connected");
  assert.equal(state(), "unknown", "a connection that was there from the start shows no card");
  // 'later' (stored), then a connection made from the home card or the settings: the card follows all the same.
  device({ [ONBOARDING_DISMISSED_STORAGE_KEY]: "1" });
  load();
  assert.equal(state(), "skippedForever");
  useFirstRunStore.getState().noteImageState("notConnected");
  useFirstRunStore.getState().noteImageState("checking");
  useFirstRunStore.getState().noteImageState("connected");
  assert.equal(state(), "connected", "a connection that came up after 'not connected' was read");
  assert.equal(useFirstRunStore.getState().unconnectedSeen, false, "it is used up");
  useFirstRunStore.getState().noteImageState("connected");
  assert.equal(state(), "connected");
  // The welcome's own connection keeps its path: connecting stays connecting until `noteConnected` says so.
  load().startConnecting();
  useFirstRunStore.getState().noteImageState("notConnected");
  useFirstRunStore.getState().noteImageState("connected");
  assert.equal(state(), "connecting");
  useFirstRunStore.getState().noteConnected();
  assert.equal(state(), "connected");
});
