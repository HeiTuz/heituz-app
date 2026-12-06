import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { hasCommandModifier } from "../ui/src/lib/modifierChord.ts";
import type { AccountStatus } from "../ui/src/lib/accountStatus.ts";
import { loadUiModule } from "./_renderUi.ts";

/**
 * What the review of P4 wave 1 found, in what plain Node can hold (the browser side is ui/e2e/ui-p4w1-review.spec.ts): the shortcut's modifier, a toast
 * with a button staying long enough to be reached, who sees a balance, a dialog's description, a shell button that
 * leaves for the settings asking first, the confirm dialog that moved to the kit. No sentence of prose is pinned.
 */

const read = (path: string) => readFileSync(path, "utf8");

test("the command menu's shortcut takes Command on Apple platforms and Ctrl elsewhere, never both: Ctrl+K on a Mac belongs to the text field", () => {
  assert.equal(hasCommandModifier({ metaKey: true, ctrlKey: false }, true), true);
  assert.equal(hasCommandModifier({ metaKey: false, ctrlKey: true }, true), false, "Ctrl+K deletes to the end of the line on a Mac");
  assert.equal(hasCommandModifier({ metaKey: true, ctrlKey: true }, true), false);
  assert.equal(hasCommandModifier({ metaKey: false, ctrlKey: true }, false), true);
  assert.equal(hasCommandModifier({ metaKey: true, ctrlKey: false }, false), false, "the Windows key is not the modifier");
  assert.match(read("ui/src/components/shell/CommandMenuHost.tsx"), /hasCommandModifier\(event\)/);
});

test("a toast that carries a button stays longer than a plain line, so its button can be reached from the keyboard", async () => {
  const overlay = await loadUiModule<{ TOAST_VISIBLE_MS: number; TOAST_ACTION_VISIBLE_MS: number; toastVisibleMsOf: (options: { cta?: unknown }) => number }>(
    `export { TOAST_VISIBLE_MS, TOAST_ACTION_VISIBLE_MS, toastVisibleMsOf } from "./ui/src/components/ui/overlay/toast.tsx";`,
  );
  const cta = { label: "보기", onClick: () => undefined };
  assert.equal(overlay.toastVisibleMsOf({}), overlay.TOAST_VISIBLE_MS);
  assert.equal(overlay.toastVisibleMsOf({ cta }), overlay.TOAST_ACTION_VISIBLE_MS);
  assert.ok(overlay.TOAST_ACTION_VISIBLE_MS >= 10_000, "long enough to read it and Tab to it");
});

const status = (credits: Partial<AccountStatus["credits"]>): AccountStatus =>
  ({ image: { state: "connected", connected: [], signedOut: false }, credits: { state: "ready", balance: 0, low: false, pastDue: false, accountId: null, grantPeriodId: null, ...credits }, firstRun: "unknown" });

test("only someone who holds credits sees a balance: credits available, or granted and used up; an account that never received any has nothing to show", async () => {
  const strip = await loadUiModule<{ heldBalanceOf: (status: AccountStatus) => number | null }>(`export { heldBalanceOf } from "./ui/src/components/shell/AccountStrip.tsx";`);
  assert.equal(strip.heldBalanceOf(status({ balance: 70 })), 70);
  assert.equal(strip.heldBalanceOf(status({ balance: 0, low: true })), 0, "granted once and used up: the balance is what they came to see");
  assert.equal(strip.heldBalanceOf(status({ balance: 0, low: false })), null, "never granted: no item");
  assert.equal(strip.heldBalanceOf(status({ state: "signedOut", balance: null })), null);
});

test("the three dialogs that lost their description in the move to Modal name it again, and the text they point at exists (Modal's own pass-through is in ui-primitives-feedback)", () => {
  for (const [file, body] of [
    ["ui/src/components/run-plan/RunPlanDialog.tsx", "run-plan-body"],
    ["ui/src/components/CustomSizeConfirmModal.tsx", "custom-size-confirm-body"],
    ["ui/src/components/OnboardingPopup.tsx", "onboarding-lead"],
  ] as const) {
    const source = read(file);
    assert.match(source, new RegExp(`describedBy="${body}"`), `${file} points at its description`);
    assert.ok(source.includes(`id="${body}"`) || source.includes(`describedById="${body}"`), `${file}: the text it points at exists`);
  }
});

test("a status that appears because of what the user just did is announced: the six notes that were live regions before the move say so", () => {
  const sites: ReadonlyArray<readonly [string, RegExp]> = [
    ["ui/src/components/settings/AccountLoginButton.tsx", /<StatusNote tone="progress" live="polite">\{t\("settings\.quota\.startingLogin"\)/],
    ["ui/src/components/settings/MpwAccountConnections.tsx", /<StatusNote tone="info" live="polite">\{t\("mpw\.connect\.claudeCanceled"\)/],
    ["ui/src/components/WorkSettingsPopup.tsx", /<StatusNote tone="info" live="polite">\{t\("workSettings\.connectMpw"\)/],
    ["ui/src/components/settings/AccountDisconnect.tsx", /<StatusNote tone="progress" live="polite">\{t\("settings\.account\.disconnecting"\)/],
    ["ui/src/components/settings/DesktopSettingsSection.tsx", /<StatusNote tone="progress" live="polite">\{t\("common\.loading"\)/],
    ["ui/src/components/settings/DesktopSettingsSection.tsx", /<StatusNote tone="warning" live="polite">\{t\("settings\.desktop\.pending\.notice"\)/],
  ];
  for (const [file, pattern] of sites) assert.match(read(file), pattern, file);
  assert.match(read("ui/src/components/shell/ShellNotice.tsx"), /role=\{notice\.kind === "pastDue" \? "status" : undefined\}/, "a failed payment is told to a screen reader");
});

test("the shell's buttons, the command menu and the toast's credit button leave for the settings through the leave guard", async () => {
  const lib = await loadUiModule<{
    openAccountSettings: (target: string) => void;
    setLeaveGuard: (guard: () => Promise<boolean>) => () => void;
    resetLeaveGuardForTests: () => void;
    requested: () => unknown;
    reset: () => void;
    opened: () => string[];
  }>(`
    import { useAppStore } from "./ui/src/store/useAppStore";
    import { openAccountSettings } from "./ui/src/lib/settingsFocus.ts";
    import { setLeaveGuard, resetLeaveGuardForTests } from "./ui/src/lib/leaveGuard.ts";
    import { useSettingsFocus } from "./ui/src/lib/settingsFocusRequest.ts";
    globalThis.window = { location: { hash: "" }, history: { replaceState(_a, _b, hash) { globalThis.window.location.hash = hash; } } };
    const calls = [];
    const state = useAppStore.getState();
    Object.assign(state, {
      settingsOpen: false, libraryTab: "results", homeView: "start", uiMode: "photo-edit",
      openSettings(section) { calls.push("settings:" + section); state.settingsOpen = true; },
      closeSettings() { state.settingsOpen = false; },
      setUIMode() {}, setLibraryTab() {}, setHomeView() {},
    });
    export { openAccountSettings, setLeaveGuard, resetLeaveGuardForTests };
    export const requested = () => useSettingsFocus.getState().target ?? useSettingsFocus.getState().pending ?? null;
    export const reset = () => { state.settingsOpen = false; calls.length = 0; resetLeaveGuardForTests(); };
    export const opened = () => [...calls];
  `);
  lib.reset();
  // No guard registered: it opens at once, as it always did.
  lib.openAccountSettings("plan");
  assert.deepEqual(lib.opened(), ["settings:account"]);
  // A screen holding work it would lose says no: nothing opens.
  lib.reset();
  lib.setLeaveGuard(async () => false);
  lib.openAccountSettings("plan");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(lib.opened(), [], "a no leaves everything where it was");
  // A yes opens it.
  lib.reset();
  lib.setLeaveGuard(async () => true);
  lib.openAccountSettings("plan");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(lib.opened(), ["settings:account"]);
  const menu = read("ui/src/components/shell/CommandMenu.tsx");
  assert.doesNotMatch(menu, /navigateTo\(/, "the menu's settings entries go through navigateGuarded");
});

test("the prompt-builder's confirmation is the kit's ConfirmDialog, not a portal in the plan dialog's markup", () => {
  const source = read("ui/src/components/prompt-builder/PromptBuilderStructuredCard.tsx");
  assert.match(source, /<ConfirmDialog open /);
  assert.doesNotMatch(source, /createPortal|run-plan-backdrop|modal__btn|useModalFocus/);
});

test("the settings page draws the resume-editing chip in its own flow, and the tray draws it nowhere else", () => {
  const chip = read("ui/src/components/shell/ContinueChip.tsx");
  assert.match(chip, /if \(settingsOpen !== inline\) return null;/);
  assert.match(read("ui/src/components/SettingsWorkspace.tsx"), /<ContinueChip inline \/>/);
  assert.match(read("ui/src/components/shell/ShellTray.tsx"), /<ContinueChip \/>/);
});
