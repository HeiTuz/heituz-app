import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readSourceTree } from "./_readTree.mjs";
import { distinctToastRows } from "../ui/src/lib/toastRows.ts";
import { toastHostOf } from "../ui/src/theme/toastHost.ts";
import { assertMobileNavFitsTabs, touchLen } from "./_cssLength.ts";

const storeSource = readSourceTree("ui/src/store/useAppStore.ts");
const toastSource = readFileSync("ui/src/components/Toast.tsx", "utf8");
const errorCardSource = readFileSync("ui/src/components/ErrorCard.tsx", "utf8");
const cssSource = readSourceTree("ui/src/index.css");

test("WP03 source constraints isolate wrapping and action geometry to cards", () => {
  const rule = (selector) => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = cssSource.match(new RegExp(`${escaped}\\s*\\{([^}]+)\\}`));
    assert.ok(match, `missing CSS rule ${selector}`);
    return match[1];
  };
  assert.match(rule(".toast--card"), new RegExp(String.raw`grid-template-columns:\s*minmax\(0,\s*1fr\) ${touchLen()}`));
  assert.match(rule(".toast--card"), /width:\s*min\(560px,\s*100%\)/);
  const message = rule(".toast--card .toast__message");
  for (const declaration of [/white-space:\s*normal/, /overflow:\s*visible/, /text-overflow:\s*clip/,
    /overflow-wrap:\s*anywhere/, /grid-row:\s*1/]) assert.match(message, declaration);
  const cta = rule(".toast--card .toast__cta");
  for (const declaration of [/grid-column:\s*1 \/ -1/, /grid-row:\s*2/, new RegExp(String.raw`min-height:\s*${touchLen()}`),
    /max-width:\s*100%/]) assert.match(cta, declaration);
  const dismiss = rule(".toast--card .toast__dismiss");
  for (const declaration of [new RegExp(String.raw`width:\s*${touchLen()}`), new RegExp(String.raw`height:\s*${touchLen()}`), /grid-column:\s*2/]) assert.match(dismiss, declaration);
  assert.ok(cssSource.indexOf(".toast--card .toast__message") > cssSource.indexOf(".toast__dismiss:hover"));
  assert.match(rule(".toast--card .toast__dismiss:focus-visible"), /outline:\s*2px solid var\(--accent\)/);
});

test("toast store keeps an append-only visible log with dismiss support", () => {
  assert.match(
    storeSource,
    /type ToastEntry = \{ message: string; error: boolean; id: number; createdAt: number \}/,
    "toast entries should preserve message, severity, id, and creation time",
  );
  assert.match(storeSource, /toastLog: ToastEntry\[\]/, "app state should expose a visible toast log");
  assert.match(storeSource, /errorCardLog: ErrorCardEntry\[\]/, "app state should expose a visible error-card log");
  assert.match(storeSource, /dismissToast: \(id: number\) => void/, "app state should expose per-toast dismissal");
  assert.match(storeSource, /dismissErrorCard: \(id\?: number\) => void/, "app state should expose per-error-card dismissal");
  assert.match(storeSource, /toastLog: \[\]/, "initial state should start with an empty toast log");
  assert.match(storeSource, /errorCardLog: \[\]/, "initial state should start with an empty error-card log");
  assert.match(
    storeSource,
    /toastLog: \[\.\.\.s\.toastLog, entry\]/,
    "showToast should append instead of replacing the visible stack",
  );
  assert.match(
    storeSource,
    /toastLog\.filter\(\(toast\) => toast\.id !== id\)/,
    "dismissToast should remove only the requested toast row",
  );
  assert.match(
    storeSource,
    /errorCardLog\.filter\(\(card\) => card\.id !== id\)/,
    "dismissErrorCard should remove only the requested error row",
  );
});

test("the toast host shows the logs through astryx's useToast: at most 5 rows, the same words once, a row closes its log entry, an error card stays", () => {
  assert.match(toastSource, /import \{ useToast, type ToastOptions \} from "\.\/ui"/, "the host reads the kit's toast, never astryx");
  assert.match(toastSource, /TOAST_MAX_VISIBLE = 5/, "visible toasts are capped at 5");
  assert.match(toastSource, /\.slice\(-TOAST_MAX_VISIBLE\)/, "rows are sliced to the newest few");
  assert.match(toastSource, /distinctToastRows\(/, "the same words are one row");
  assert.match(toastSource, /errorCards = useAppStore\(\(s\) => s\.errorCardLog\)/, "error cards join the same stack");
  assert.match(toastSource, /kind: "error-card"/, "central error cards are converted into stack rows");
  assert.match(toastSource, /refs\.dismissToast\(Number\(id\)\)/, "a closed toast leaves the log by its id");
  assert.match(toastSource, /refs\.dismissErrorCard\(Number\(id\)\)/, "a closed error card leaves the log by its id");
  assert.match(toastSource, /error: true, card: true, sticky: true/, "an error card stays until it is closed");
  assert.match(toastSource, /error: row\.error, card: row\.error, tone: row\.error \? "error" : undefined/, "an error toast is an error to astryx (announced assertively by its live region) and a card");
  assert.match(toastSource, /\$\{row\.cardKey \?\? "errorCard\.unknown"\}\.cta/, "the card's button words are the registry's");
  assert.doesNotMatch(toastSource, /className="toast-stack"|createPortal/, "the stack's container is astryx's, not the app's");
  assert.doesNotMatch(toastSource, /setTimeout|visibilitychange/, "the timer and the pause under the pointer are astryx's");
  assert.doesNotMatch(errorCardSource, /error-card-backdrop/, "ErrorCard should not render a central blocking backdrop");
  // The kit's toast keeps the app's markup and names its close button by the dictionary's word.
  const kit = readFileSync("ui/src/components/ui/overlay/toast.tsx", "utf8");
  assert.match(kit, /className="toast__dismiss" aria-label=\{dismissLabel\}/);
  assert.match(kit, /t\("common\.dismiss"\)/);
  assert.match(kit, /className="toast__message"/);
  assert.match(kit, /className="toast__cta"/);
  assert.match(cssSource, /\.toast__message\s*\{[\s\S]*white-space:\s*nowrap/, "toast rows stay one line");
  assert.match(cssSource, /\.toast__message\s*\{[\s\S]*text-overflow:\s*ellipsis/, "long toast rows ellipsize");
  assert.doesNotMatch(cssSource, /\.toast-stack\b/, "no rule is left for a container that is not drawn any more");
});

test("the toast host's place: a desktop's bottom-right corner, 5 at most; on a phone above the tab bar and the preview strip, and from the top on the create screen", () => {
  // The card sits one `--spacing-4` inside astryx's viewport, so each inset is the wanted edge (an app spacing step, rem) minus it.
  const desktop = toastHostOf(false, false);
  assert.equal(desktop.position, "bottomEnd");
  assert.equal(desktop.maxVisible, 5);
  assert.equal(desktop.inset?.end, "calc(var(--sp-6) - var(--spacing-4))", "24px from the right edge");
  assert.match(String(desktop.inset?.bottom), /calc\(var\(--node-review-bar-h, 0px\) \+ var\(--sp-6\) - var\(--spacing-4\)\)/, "24px from the edge, and above the workflow's output review bar while it is up");
  const phone = toastHostOf(true, false);
  assert.equal(phone.position, "bottomEnd", "every phone screen but create has the tab bar at the bottom");
  assert.equal(phone.maxVisible, 5);
  assert.match(String(phone.inset?.bottom), /calc\(var\(--mobile-nav-h\) \+ var\(--preview-banner-h, 0px\) \+ var\(--node-review-bar-h, 0px\) \+ var\(--sp-2\) - var\(--spacing-4\)\)/, "above the tab bar, the preview strip and the output review bar, 8px clear");
  assert.deepEqual([phone.inset?.start, phone.inset?.end], [0, 0], "16px in from both sides");
  const create = toastHostOf(true, true);
  assert.equal(create.position, "topEnd", "create has a generate button stuck to the bottom: its toasts come in from the top");
  assert.match(String(create.inset?.top), /calc\(max\(env\(safe-area-inset-top, 0px\), var\(--create-head-bottom, 0px\)\) \+ var\(--sp-3\) - var\(--spacing-4\)\)/, "12px below the safe area, or below the screen's own head when that is lower");
  assert.equal(create.maxVisible, 5);
});

test("on a phone the preview strip sits above the tab bar, and the generate button's own offsets are the tab bar's", () => {
  const phone = readFileSync("ui/src/styles/toast-mobile.css", "utf8");
  assert.match(cssSource, /@import "\.\/styles\/toast-mobile\.css";/);
  assert.ok(cssSource.indexOf("toast-mobile.css") > cssSource.indexOf("toast-modal.css"));
  assertMobileNavFitsTabs(cssSource, assert.equal);
  assert.match(cssSource, /\.nav-rail--mobile \{[^}]*box-sizing: border-box;[^}]*height: var\(--mobile-nav-h\);/);
  // The create screen's one fixed row on a phone is the bar under the result (the form is a sheet): its offsets are the tab bar's and the preview strip's.
  assert.match(readFileSync("ui/src/styles/ui-create.css", "utf8"), /\.create-bar \{\s*position: sticky; bottom: calc\(var\(--mobile-nav-h\) \+ var\(--preview-banner-h, 0px\)\);/);
  assert.match(phone, /body:has\(> \.offline-preview-banner\) \{ --preview-banner-h: 26px; \}/);
  assert.match(phone, /\.offline-preview-banner \{[^}]*bottom: var\(--mobile-nav-h\) !important;/);
  assert.match(readFileSync("routes/offlinePreview.ts", "utf8"), /class="offline-preview-banner"/);
  assert.doesNotMatch(phone, /\.toast-stack|\.mobile-app-bar/, "the toasts' place is the host's, and the top bar is gone");
});

test("the stack shows the same words once and the log keeps every toast", () => {
  const rows = [{ id: 1, message: "same", error: true }, { id: 2, message: "other", error: false }, { id: 3, message: "same", error: true }, { id: 4, message: "same", error: false }];
  assert.deepEqual(distinctToastRows(rows).map((row) => [row.id, row.sameIds]), [[2, [2]], [3, [1, 3]], [4, [4]]]);
});
