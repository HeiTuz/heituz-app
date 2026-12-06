import assert from "node:assert/strict";
import { test } from "node:test";
import { withJobTrackingUi, type JobTrackingUiFixture } from "./_jobTrackingUiFixture.ts";

/**
 * Where the app is, as the address says it (P5b S5). Every mode switch goes through navigateTo and writes the hash with
 * replaceState; whatever changes the screen another way is followed; and a reload or Back brings the screen back. The real
 * store runs; the address bar is a stand-in with a counter for the history entries it would have grown.
 */

interface Address { entries: number; writes: string[]; location: URL }

function address(fixture: JobTrackingUiFixture, hash = ""): Address {
  const view = (globalThis as unknown as { window: { location: URL; history: unknown } }).window;
  const state: Address = { entries: 0, writes: [], location: view.location };
  state.location.hash = hash;
  view.history = {
    replaceState(_state: unknown, _title: string, url: string) { state.location.hash = url; state.writes.push(url); },
    pushState() { state.entries += 1; },
  };
  void fixture;
  return state;
}

const dispatch = (name: "popstate" | "hashchange") => (globalThis as unknown as { window: EventTarget }).window.dispatchEvent(new Event(name));
const screen = (fixture: JobTrackingUiFixture) => {
  const { uiMode, settingsOpen, libraryTab } = fixture.runtime.useAppStore.getState();
  return { uiMode, settingsOpen, libraryTab };
};

test("a first run with nothing stored opens on the home screen; a stored mode is kept", async () => {
  await withJobTrackingUi(async (f) => {
    assert.equal(f.runtime.useAppStore.getState().uiMode, "home");
    assert.equal(f.runtime.loadUIMode(), "home");
    for (const mode of ["classic", "home", "node", "library", "asset-gen", "photo-edit"]) {
      f.storage.values.set("imggen2.uiMode", mode);
      assert.equal(f.runtime.loadUIMode(), mode, `stored ${mode}`);
    }
    f.storage.values.set("imggen2.uiMode", "something-old");
    assert.equal(f.runtime.loadUIMode(), "classic", "an unknown stored value is not a first run");
  });
});

test("whoever left the app on the old shelf screen comes back to home", async () => {
  await withJobTrackingUi(async (f) => {
    f.storage.values.set("imggen2.uiMode", "assets");
    assert.equal(f.runtime.loadUIMode(), "home");
    assert.equal(f.runtime.loadLibraryTab(), "results");
    f.storage.values.set("imggen2.uiMode", "library");
    f.storage.values.set("imggen2.libraryTab", "assets");
    assert.equal(f.runtime.loadUIMode(), "home", "the retired library tab also restores home");
    assert.equal(f.runtime.loadLibraryTab(), "results");
    f.storage.values.set("imggen2.libraryTab", "results");
    assert.equal(f.runtime.loadLibraryTab(), "results", "a tab that was chosen since wins over the old screen");
    f.storage.values.set("imggen2.libraryTab", "something-old");
    f.storage.values.delete("imggen2.uiMode");
    assert.equal(f.runtime.loadLibraryTab(), "results", "an unknown tab is the results");
  });
});

test("navigateTo changes the screen and names it in the address, without adding history entries", async () => {
  await withJobTrackingUi(async (f) => {
    const url = address(f);
    const store = f.runtime.useAppStore;
    f.runtime.navigateTo("node");
    assert.deepEqual(screen(f), { uiMode: "node", settingsOpen: false, libraryTab: "results" });
    assert.equal(url.location.hash, "#node");
    f.runtime.navigateTo("classic");
    assert.equal(url.location.hash, "#create");
    f.runtime.navigateTo("library");
    assert.equal(url.location.hash, "#library");
    assert.deepEqual(screen(f), { uiMode: "library", settingsOpen: false, libraryTab: "results" });
    f.runtime.openLibrary("assets");
    assert.equal(url.location.hash, "#home", "the retired tab opens home");
    f.runtime.navigateTo("classic");
    f.runtime.navigateTo("library");
    assert.equal(url.location.hash, "#library", "the rail opens generated results");
    f.runtime.navigateTo("settings", "general");
    assert.equal(url.location.hash, "#settings");
    assert.equal(store.getState().settingsOpen, true);
    assert.equal(store.getState().activeSettingsSection, "general");
    f.runtime.navigateTo("home");
    assert.deepEqual(screen(f), { uiMode: "home", settingsOpen: false, libraryTab: "results" }, "a mode closes what was open over it");
    assert.equal(url.location.hash, "#home");
    assert.equal(url.entries, 0, "the address never grows history entries");
  });
});

test("the photo-edit screen is a mode of its own, named #photo-edit in the address and kept through a reload", async () => {
  await withJobTrackingUi(async (f) => {
    const url = address(f);
    f.runtime.installRouteSync();
    f.runtime.navigateTo("photo-edit");
    assert.deepEqual(screen(f), { uiMode: "photo-edit", settingsOpen: false, libraryTab: "results" });
    assert.equal(url.location.hash, "#photo-edit");
    f.runtime.navigateTo("classic");
    assert.equal(url.location.hash, "#create");
    url.location.hash = "#photo-edit"; dispatch("popstate");
    assert.equal(f.runtime.useAppStore.getState().uiMode, "photo-edit");
    assert.equal(f.storage.values.get("imggen2.uiMode"), "photo-edit", "the screen is remembered");
    assert.equal(url.entries, 0, "the address never grows history entries");
  });
});

test("a mode that is switched off falls back, and the address names the screen that really opened", async () => {
  await withJobTrackingUi(async (f) => {
    const url = address(f);
    f.runtime.navigateTo("agent");
    assert.equal(f.runtime.useAppStore.getState().uiMode, "classic");
    assert.equal(url.location.hash, "#create");
  }, { VITE_IMGGEN2_AGENT_MODE: "0" });
});

test("a reload comes back to the screen in the address, Back and edits follow it", async () => {
  await withJobTrackingUi(async (f) => {
    const url = address(f, "#node");
    const stop = f.runtime.installRouteSync();
    assert.equal(f.runtime.useAppStore.getState().uiMode, "node", "the hash wins over the stored (here: default) mode");
    assert.deepEqual(url.writes, [], "nothing to rewrite when they agree");

    url.location.hash = "#create"; dispatch("popstate");
    assert.deepEqual(screen(f), { uiMode: "classic", settingsOpen: false, libraryTab: "results" });
    url.location.hash = "#settings"; dispatch("popstate");
    assert.equal(f.runtime.useAppStore.getState().settingsOpen, true);
    url.location.hash = "#library/assets"; dispatch("hashchange");
    assert.deepEqual(screen(f), { uiMode: "home", settingsOpen: false, libraryTab: "results" }, "the retired tab closes settings and opens home");
    assert.equal(url.location.hash, "#home");
    url.location.hash = "#library"; dispatch("hashchange");
    assert.deepEqual(screen(f), { uiMode: "library", settingsOpen: false, libraryTab: "results" });
    url.location.hash = "#home"; dispatch("popstate");
    assert.deepEqual(screen(f), { uiMode: "home", settingsOpen: false, libraryTab: "results" }, "going back to a mode closes the sheets");
    url.location.hash = "#canvas"; dispatch("hashchange");
    assert.equal(f.runtime.useAppStore.getState().uiMode, "classic");
    assert.equal(url.location.hash, "#create", "an old spelling is rewritten to the current one");

    stop();
    url.location.hash = "#node"; dispatch("popstate");
    assert.equal(f.runtime.useAppStore.getState().uiMode, "classic", "detached: the address no longer moves the app");
    f.runtime.useAppStore.getState().setUIMode("library");
    assert.equal(url.location.hash, "#node", "detached: the app no longer writes the address");
  });
});

test("a deep link to the retired library tab opens home, and results still open the library", async () => {
  await withJobTrackingUi(async (f) => {
    const url = address(f, "#library/assets");
    f.runtime.installRouteSync();
    const store = f.runtime.useAppStore;
    assert.deepEqual(screen(f), { uiMode: "home", settingsOpen: false, libraryTab: "results" });
    assert.equal(url.location.hash, "#home");
    store.getState().setLibraryTab("results");
    f.runtime.navigateTo("library");
    assert.equal(url.location.hash, "#library");
    assert.equal(f.storage.values.get("imggen2.libraryTab"), "results", "the tab is remembered");
    store.getState().setUIMode("classic");
    assert.equal(url.location.hash, "#create");
  });
});

test("the store no longer exposes the retired asset-detail navigation action", async () => {
  await withJobTrackingUi(async (f) => {
    const url = address(f, "#node");
    f.runtime.installRouteSync();
    assert.equal("openAssetDetail" in f.runtime.useAppStore.getState(), false);
    assert.deepEqual(screen(f), { uiMode: "node", settingsOpen: false, libraryTab: "results" });
    assert.equal(url.location.hash, "#node");
    assert.equal(f.runtime.useAppStore.getState().pendingAssetDetailId, null);
  });
});

test("without a hash the address takes the app's screen; an unknown hash falls back to home and is corrected", async () => {
  await withJobTrackingUi(async (f) => {
    const empty = address(f, "");
    const stop = f.runtime.installRouteSync();
    assert.equal(empty.location.hash, "#home");
    stop();
    const other = address(f, "#elsewhere");
    f.runtime.installRouteSync();
    assert.equal(other.location.hash, "#home", "an address no screen claims is corrected to home");
    assert.equal(f.runtime.useAppStore.getState().uiMode, "home");
    f.runtime.useAppStore.getState().setUIMode("classic");
    assert.equal(other.location.hash, "#create");
  });
});

test("an unknown hash at start and on a later edit opens home; the work-defaults hash is left for the dialog", async () => {
  await withJobTrackingUi(async (f) => {
    const url = address(f, "#agents");
    const stop = f.runtime.installRouteSync();
    assert.equal(f.runtime.useAppStore.getState().uiMode, "home", "a screen-less address does not leave the last screen up");
    assert.deepEqual(screen(f), { uiMode: "home", settingsOpen: false, libraryTab: "results" });
    assert.equal(url.location.hash, "#home", "the address is corrected to name the screen on show");

    url.location.hash = "#assets"; dispatch("hashchange");
    assert.equal(f.runtime.useAppStore.getState().uiMode, "home");
    assert.equal(url.location.hash, "#home");

    f.runtime.useAppStore.getState().openSettings("providers");
    assert.equal(url.location.hash, "#settings");
    url.location.hash = "#agent-typo"; dispatch("popstate");
    assert.deepEqual(screen(f), { uiMode: "home", settingsOpen: false, libraryTab: "results" }, "an unknown hash closes what was open over the mode");
    assert.equal(url.location.hash, "#home");

    stop();
    const work = address(f, "#work-settings");
    f.runtime.installRouteSync();
    assert.equal(work.location.hash, "#home", "the stale dialog hash is replaced at start");
    work.location.hash = "#work-settings";
    f.runtime.useAppStore.getState().setUIMode("classic");
    assert.equal(work.location.hash, "#work-settings", "the dialog keeps its own hash while it is open");
  });
});

test("settings open on the account section, the first one, unless another section is asked for", async () => {
  await withJobTrackingUi(async (f) => {
    address(f);
    const store = f.runtime.useAppStore;
    assert.equal(store.getState().activeSettingsSection, "account", "the starting section is the first one");
    store.getState().openSettings();
    assert.equal(store.getState().activeSettingsSection, "account");
    store.getState().closeSettings();
    store.getState().setActiveSettingsSection("general");
    store.getState().toggleSettings();
    assert.equal(store.getState().activeSettingsSection, "account", "opened from the button, it starts at the top");
    store.getState().openSettings("providers");
    assert.equal(store.getState().activeSettingsSection, "providers", "a section that is asked for is kept");
  });
});

test("whatever changes the screen another way is followed: settings, the library tab, the first node", async () => {
  await withJobTrackingUi(async (f) => {
    const url = address(f, "#create");
    f.runtime.installRouteSync();
    const store = f.runtime.useAppStore;
    store.getState().openSettings("providers");
    assert.equal(url.location.hash, "#settings");
    store.getState().closeSettings();
    assert.equal(url.location.hash, "#create", "closing settings restores the mode's hash");
    store.setState({ uiMode: "library" });
    assert.equal(url.location.hash, "#library");
    store.getState().setLibraryTab("assets");
    assert.equal(url.location.hash, "#home");
    store.getState().openSettings();
    assert.equal(url.location.hash, "#settings", "settings cover the library, whatever its tab");
    store.getState().closeSettings();
    assert.equal(url.location.hash, "#home");
    store.setState({ uiMode: "node" });
    assert.equal(url.location.hash, "#node", "a screen switch that only sets the mode is followed too");
  });
});

test("while the work-defaults dialog owns the address, the screen does not overwrite it; a stale one is replaced at start", async () => {
  await withJobTrackingUi(async (f) => {
    const stale = address(f, "#work-settings");
    f.runtime.installRouteSync();
    assert.equal(stale.location.hash, "#home", "after a reload that dialog is not open");
    stale.location.hash = "#work-settings";
    f.runtime.useAppStore.getState().setUIMode("classic");
    assert.equal(stale.location.hash, "#work-settings", "the dialog keeps its entry");
    f.runtime.navigateTo("classic");
    assert.equal(stale.location.hash, "#create", "an explicit navigation always names the screen");
  });
});
