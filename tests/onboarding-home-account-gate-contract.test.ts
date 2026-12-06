import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { loadUiModule } from "./_renderUi.ts";
import {
  getOnboardingVisibleSnapshot,
  isOnboardingVisible,
  setOnboardingVisible,
  subscribeOnboardingVisible,
} from "../ui/src/lib/onboardingGate.ts";

// 0052: on the first run the welcome and the home screen's "account needed" card showed at once, asking for the same account
// twice. The welcome publishes that it is up; the card stands aside until it goes.

// The card is rendered from the real component and the real gate: what the test changes is the gate's flag, the same flag the
// welcome writes from its own `open`.
interface ConnectCard {
  setVisible(next: boolean): void;
  render(): string;
}

async function loadConnectCard(): Promise<ConnectCard> {
  return loadUiModule<ConnectCard>(`
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { HomeConnectCards } from "./ui/src/components/home/HomeAccount.tsx";
    import { setOnboardingVisible } from "./ui/src/lib/onboardingGate.ts";
    import { statusOfConnection } from "./tests/_homeStatus.ts";
    export const setVisible = setOnboardingVisible;
    const connection = { state: "disconnected" };
    export const render = () => renderToStaticMarkup(createElement(HomeConnectCards, { connection, credits: null, status: statusOfConnection(connection) }));`);
}

const read = (path: string) => readFileSync(path, "utf8");
const gate = read("ui/src/lib/onboardingGate.ts");
const popup = read("ui/src/components/OnboardingPopup.tsx");
const homeAccount = read("ui/src/components/home/HomeAccount.tsx");

test("executable — the visible flag flips, notifies its subscribers, and ignores a repeated value", () => {
  const seen: boolean[] = [];
  const unsubscribe = subscribeOnboardingVisible(() => seen.push(getOnboardingVisibleSnapshot()));
  try {
    assert.equal(isOnboardingVisible(), false, "nothing is up before the welcome says so");
    setOnboardingVisible(true);
    assert.equal(isOnboardingVisible(), true);
    assert.equal(getOnboardingVisibleSnapshot(), true);
    setOnboardingVisible(true);
    assert.deepEqual(seen, [true], "an unchanged value notifies nobody");
    setOnboardingVisible(false);
    assert.deepEqual(seen, [true, false]);
    assert.equal(isOnboardingVisible(), false);
  } finally {
    unsubscribe();
    setOnboardingVisible(false);
  }
  // A listener that has unsubscribed hears nothing more.
  setOnboardingVisible(true);
  assert.deepEqual(seen, [true, false]);
  setOnboardingVisible(false);
});

test("the welcome publishes its open state and clears it when it closes or unmounts", () => {
  assert.match(popup, /import \{ setOnboardingVisible \} from "\.\.\/lib\/onboardingGate";/);
  assert.match(popup, /useEffect\(\(\) => \{\s*setOnboardingVisible\(open\);\s*return \(\) => setOnboardingVisible\(false\);\s*\}, \[open\]\);/);
});

test("the gate keeps its subscription surface pure", () => {
  assert.match(gate, /export function subscribeOnboardingVisible\(listener: \(\) => void\): \(\) => void \{/);
  assert.match(gate, /return \(\) => \{ listeners\.delete\(listener\); \};/);
  assert.match(gate, /export function useOnboardingVisible\(\): boolean \{\s*return useSyncExternalStore\(subscribeOnboardingVisible, getOnboardingVisibleSnapshot, getOnboardingVisibleSnapshot\);/);
});

test("rendered — the connect card is there, gone while the welcome is up, and back when it goes", async () => {
  const card = await loadConnectCard();
  card.setVisible(false);
  const before = card.render();
  assert.match(before, /<section class="home-connect" aria-labelledby="home-connect-title" data-account-state="needed">/);
  assert.match(before, /home-connect-title" class="home-connect__title">계정 필요</);
  card.setVisible(true);
  assert.equal(card.render(), "", "the welcome is asking for the same account; the card stands aside");
  card.setVisible(false);
  assert.match(card.render(), /id="home-connect-title"[^>]*>계정 필요</, "and it comes back when the welcome goes");
});

test("the home connect card stands aside while the welcome is up, and only the cards that ask for an account do", () => {
  assert.match(homeAccount, /import \{ useOnboardingVisible \} from "\.\.\/\.\.\/lib\/onboardingGate";/);
  assert.match(homeAccount, /const onboardingVisible = useOnboardingVisible\(\);/);
  // It also stands aside from the moment the welcome is due (the account status says it opens), so the two never show side by side.
  assert.match(homeAccount, /const welcomeDue = onboardingShouldOpen\(status, \{ settingsOpen: false, anyModalOpen: false \}\);/);
  assert.match(homeAccount, /if \(\(onboardingVisible \|\| welcomeDue\) && \(state\.kind === "connect" \|\| state\.kind === "unreadable"\)\) return null;/);
  // The guard comes before the cards it hides and the credits hint: the credits and the connected branches keep their own behavior.
  const guard = homeAccount.indexOf('if ((onboardingVisible || welcomeDue) && (state.kind === "connect" || state.kind === "unreadable")) return null;');
  const unreadable = homeAccount.indexOf('if (state.kind === "unreadable") return <UnreadableCard />;');
  const hint = homeAccount.indexOf('if (state.kind === "creditsOnly")');
  const card = homeAccount.indexOf("return <NeededCard");
  assert.ok(guard >= 0 && unreadable > guard && hint > guard && card > guard, "the stand-aside guard sits above the other branches");
  assert.match(homeAccount, /const names = expired\?\.length/, "an account whose login ended is asked to log in again");
  assert.match(homeAccount, /state\.kind === "creditsOnly"[\s\S]*home-connect__hint/);
});
