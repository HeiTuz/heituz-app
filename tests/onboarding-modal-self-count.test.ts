import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Plugin } from "esbuild";
import { loadUiModule } from "./_renderUi.ts";

/**
 * The first-run welcome is a Modal, and a Modal counts itself: it joins the open-modal registry the moment it mounts, and the rule that opens the
 * welcome (`onboardingShouldOpen`) stands down "when any other modal is open". Read naively, the welcome would see its own mount as another modal
 * and close the instant it appeared. `welcomeOpenOf` is the decision the component makes: while the welcome is up (`held`) the count is left out.
 * The welcome's other answers are untouched here and stay in first-run-store.test.ts and onboarding-home-account-gate-contract.test.ts.
 */

const root = fileURLToPath(new URL("../", import.meta.url));

/** The brand mark is an image and the status hook asks a server: this decision needs neither. */
const stubs: Plugin = { name: "welcome-stubs", setup(b) {
  const sources: Record<string, string> = {
    useAccountStatus: "export const useAccountStatus = () => ({ status: null });",
    BrandMark: "export const BrandMark = () => null;",
  };
  b.onResolve({ filter: /(hooks\/useAccountStatus|\.\/BrandMark)$/ }, (args) => ({ path: args.path.split("/").pop()!, namespace: "welcome-stub" }));
  b.onLoad({ filter: /.*/, namespace: "welcome-stub" }, (args) => ({ loader: "js", contents: sources[args.path]!, resolveDir: root }));
} };

interface Subject {
  signedOut(firstRun: string): unknown;
  welcomeOpenOf(status: unknown, context: { settingsOpen: boolean; anyModalOpen: boolean; held: boolean }): boolean;
  selfCounted(): { whileMounted: boolean; afterUnmount: boolean };
}

const load = () => loadUiModule<Subject>(`
  import { accountStatusOf } from "./ui/src/lib/accountStatus.ts";
  import { welcomeOpenOf } from "./ui/src/components/OnboardingPopup.tsx";
  import { registerOpenModal, openModalCount } from "./ui/src/components/ui/overlay/openModals.ts";
  export const signedOut = (firstRun) => accountStatusOf({ oauth: { status: "auth_required" }, grok: { status: "offline" },
    keyStatus: { gemini: { configured: false }, vertex: { configured: false } }, credit: null, firstRun });
  export { welcomeOpenOf };
  export const selfCounted = () => { const release = registerOpenModal(); const whileMounted = openModalCount() > 0; release(); return { whileMounted, afterUnmount: openModalCount() > 0 }; };`, [stubs]);

const none = { settingsOpen: false, anyModalOpen: false, held: false };

test("with nothing else open the welcome opens for a signed-out first run", async () => {
  const subject = await load();
  assert.equal(subject.welcomeOpenOf(subject.signedOut("unknown"), none), true);
});

test("another modal that is already open keeps the welcome from opening", async () => {
  const subject = await load();
  assert.equal(subject.welcomeOpenOf(subject.signedOut("unknown"), { ...none, anyModalOpen: true }), false);
});

test("the welcome's own mount counts as an open modal, and that does not close it", async () => {
  const subject = await load();
  const status = subject.signedOut("unknown");
  // The Modal registers itself on mount: from then on the count is above zero without any other modal being open.
  assert.deepEqual(subject.selfCounted(), { whileMounted: true, afterUnmount: false });
  assert.equal(subject.welcomeOpenOf(status, { settingsOpen: false, anyModalOpen: true, held: true }), true, "up, and counted by its own Modal: still up");
  // Without the memory of being up, the same count reads as someone else's modal: this is the self-closing the hold prevents.
  assert.equal(subject.welcomeOpenOf(status, { settingsOpen: false, anyModalOpen: true, held: false }), false);
});

test("a held welcome still closes for what always closed it: the settings opening, or the account no longer being signed out", async () => {
  const subject = await load();
  assert.equal(subject.welcomeOpenOf(subject.signedOut("unknown"), { settingsOpen: true, anyModalOpen: true, held: true }), false);
  for (const decided of ["skippedForever", "skippedSession", "connecting", "connected"]) {
    assert.equal(subject.welcomeOpenOf(subject.signedOut(decided), { settingsOpen: false, anyModalOpen: true, held: true }), false, decided);
  }
});

test("the component reads its open state through that decision with its own memory of being up", () => {
  const source = readFileSync("ui/src/components/OnboardingPopup.tsx", "utf8");
  assert.match(source, /welcomeOpenOf\(status, \{ settingsOpen, anyModalOpen, held \}\)/);
  assert.match(source, /if \(open !== held\) setHeld\(open\)/);
  assert.match(source, /<Modal open labelledBy="onboarding-title"/);
  // Escape and a press outside hold the welcome back for this page load only: both reach the one handler that says "not now".
  assert.match(source, /onClose=\{\(\) => hideForNow\(\)\}/);
});
