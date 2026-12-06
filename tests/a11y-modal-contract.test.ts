import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readLibraryFile, readLibraryResultsSource } from "./_librarySource.mjs";
import { loadUiModule } from "./_renderUi.ts";

// WP1 (devlog/_plan/260726_zero-backlog-frontend-qa/010_a11y_foundation.md):
// every dialog surface must declare modal semantics and delegate focus handling to the
// shared hook. Rolling your own Escape listener drops focus trapping and focus restore,
// which is exactly the regression this contract exists to prevent.

// A surface keeps its own markup (a), or has moved onto the shared Modal of components/ui (b). The table says which; a surface moves from (a) to (b)
// in the bundle that rebuilds it and changes its row in that same commit. Nothing is dropped: (b) asks for the same things through the primitive.
type Via = "literal" | "primitive";
const DIALOG_SURFACES: ReadonlyArray<readonly [path: string, via: Via]> = [
  ["ui/src/components/PromptDetailModal.tsx", "primitive"],
  ["ui/src/components/GenerationLogDetailModal.tsx", "primitive"],
  ["ui/src/components/CustomSizeConfirmModal.tsx", "primitive"],
  ["ui/src/components/OnboardingPopup.tsx", "primitive"],
  ["ui/src/components/ProviderReadinessPopup.tsx", "primitive"],
  ["ui/src/components/MetadataRestoreDialog.tsx", "primitive"],
  ["ui/src/components/ApiDisabledModal.tsx", "primitive"],
  ["ui/src/components/run-plan/RunPlanDialog.tsx", "primitive"],
];

/** (b): the file imports Modal from components/ui and gives every <Modal> a name through label or labelledBy. */
function usesNamedPrimitive(src: string): boolean {
  const importsModal = /import\s*\{[^}]*\bModal\b[^}]*\}\s*from\s*["'][^"']*components\/ui(?:\/overlay)?["']|import\s*\{[^}]*\bModal\b[^}]*\}\s*from\s*["'](?:\.\.?\/)+ui(?:\/overlay)?["']/.test(src);
  const tags = [...src.matchAll(/<Modal\b[^>]*>/gs)].map((match) => match[0]);
  return importsModal && tags.length > 0 && tags.every((tag) => /\b(?:label|labelledBy)=/.test(tag));
}

const SHARED_MODAL = "ui/src/components/ui/overlay/Modal.tsx";

test("dialog surfaces declare modal semantics", () => {
  for (const [path, via] of DIALOG_SURFACES) {
    const src = readFileSync(path, "utf8");
    if (via === "primitive") {
      assert.ok(usesNamedPrimitive(src), `${path} must import Modal from components/ui and name every <Modal> with label or labelledBy`);
      continue;
    }
    assert.match(src, /role="dialog"/, `${path} must declare role="dialog"`);
    assert.match(src, /aria-modal="true"/, `${path} must declare aria-modal`);
    assert.match(
      src,
      /aria-label(ledby)?=/,
      `${path} must name its dialog via aria-label or aria-labelledby`,
    );
  }
});

test("dialog surfaces use the shared focus hook", () => {
  for (const [path, via] of DIALOG_SURFACES) {
    // A surface on the primitive gets it from there: Modal.tsx is held to it below.
    if (via === "primitive") continue;
    assert.match(readFileSync(path, "utf8"), /useModalFocus/, `${path} must use useModalFocus`);
  }
});

test("dialog surfaces do not register their own Escape listener", () => {
  for (const [path] of DIALOG_SURFACES) {
    const src = readFileSync(path, "utf8");
    assert.doesNotMatch(
      src,
      /addEventListener\(\s*"keydown"/,
      `${path} must not add a competing keydown listener; useModalFocus owns Escape`,
    );
  }
});

test("the shared Modal declares modal semantics itself, joins the shared focus stack and listens for no key of its own", () => {
  const src = readFileSync(SHARED_MODAL, "utf8");
  assert.match(src, /role="dialog"/);
  assert.match(src, /aria-modal="true"/);
  assert.match(src, /aria-labelledby=/);
  assert.match(src, /aria-label=/);
  assert.match(src, /useModalFocus/);
  assert.doesNotMatch(src, /addEventListener\(\s*"keydown"|onKeyDown/, "Escape comes from useModalFocus and astryx's layer stack, matched once per press");
  for (const sibling of ["ConfirmDialog.tsx", "Sheet.tsx"]) {
    assert.match(readFileSync(`ui/src/components/ui/overlay/${sibling}`, "utf8"), /useModalFocus/, `${sibling} must join the shared focus stack`);
  }
});

test("the table's rows are the surfaces the contract names, and a primitive row is checked by the same rule as a literal one", () => {
  assert.equal(DIALOG_SURFACES.length, 8);
  assert.equal(new Set(DIALOG_SURFACES.map(([path]) => path)).size, DIALOG_SURFACES.length);
  // The (b) rule must not pass a Modal without a name, nor a file that only mentions the word.
  const named = `import { Modal } from "../components/ui";\nexport const A = () => <Modal open label="x" onClose={f}>y</Modal>;`;
  assert.equal(usesNamedPrimitive(named), true);
  assert.equal(usesNamedPrimitive(named.replace('label="x" ', "")), false, "an unnamed <Modal> passes");
  assert.equal(usesNamedPrimitive("// Modal is not imported here\nexport const B = () => <Modal open labelledBy=\"t\" />;"), false, "a Modal that is not imported from components/ui passes");
  assert.equal(usesNamedPrimitive(named.replace("<Modal open label", "<Modal open labelledBy")), true);
});

const renderModal = (open: boolean) => loadUiModule<{ html: () => string }>(`
  import { createElement } from "react";
  import { renderToStaticMarkup } from "react-dom/server";
  import { Modal } from "./ui/src/components/ui/overlay/Modal.tsx";
  export const html = () => renderToStaticMarkup(createElement(Modal, { open: ${open}, onClose() {}, labelledBy: "modal-title" }, createElement("h2", { id: "modal-title" }, "Title"), createElement("button", { type: "button" }, "Body")));
`).then((m) => m.html());

test("an open Modal renders as a named dialog and a closed one leaves nothing in the page", async () => {
  const open = await renderModal(true);
  assert.match(open, /^<dialog\b/);
  assert.match(open, /role="dialog"/);
  assert.match(open, /aria-labelledby="modal-title"/);
  // astryx adds aria-modal itself on the client (it leaves it off in server markup on purpose, so that markup never claims a modal state it does not yet have);
  // Modal.tsx declares it too (checked above), and a browser probe reads the live attribute.
  assert.match(open, /Title/);
  assert.equal(await renderModal(false), "", "a closed Modal must mount nothing");
});

const renderGalleryFilter = (props: Record<string, unknown>) => loadUiModule<{ html: (props: Record<string, unknown>) => string }>(`
  import { createElement } from "react";
  import { renderToStaticMarkup } from "react-dom/server";
  import { GalleryFilterTabs } from "./ui/src/components/gallery/GalleryFilterTabs.tsx";
  export const html = (props) => renderToStaticMarkup(createElement(GalleryFilterTabs, props));
`).then((m) => m.html(props));

test("gallery filters are one named native select, so the browser owns arrow keys and focus", async () => {
  // The filters used to be a hand-made tablist with roving tabindex; they are a native <select> now (shared Select),
  // which is keyboard-operable and focusable by itself. What must hold is an accessible name and the selected value.
  const markup = await renderGalleryFilter({
    className: "gallery-filter", ariaLabel: "Scope", value: "all", onChange() {},
    tabs: [{ value: "all", label: "All" }, { value: "session", label: "Session" }],
  });
  assert.match(markup, /<select[^>]*aria-label="Scope"/);
  assert.doesNotMatch(markup, /role="tab"|tabindex="-1"/);
  assert.match(markup, /<option value="all"[^>]*>All<\/option>/);
  // The library's own two tabs are the one tablist of the screen, and they use the shared keyboard contract.
  // The results tab must not hand-roll another one that bypasses it.
  const libraryTabs = readLibraryFile("LibraryTabs.tsx");
  // The tabs are the kit's: its tablist pattern has the roving tabindex and the arrow, Home and End keys, so nothing is wired by hand here.
  assert.match(libraryTabs, /<Tabs\b/, "the library tablist is the kit's Tabs");
  assert.match(libraryTabs, /panelId: "library-panel"/, "each tab names the panel it opens");
  assert.doesNotMatch(libraryTabs, /pattern="navigation"/, "a tablist, not a navigation row");
  const gallery = readLibraryResultsSource().replace(libraryTabs, "");
  assert.doesNotMatch(gallery, /role="tablist"/, "gallery filters must use GalleryFilterTabs");
});

test("a disabled filter value never leaves the control unreachable", async () => {
  // The scope filter can have its selected value disabled (no active session). A native select stays focusable as long
  // as one option is enabled, and the disabled one cannot be chosen; with every option disabled the whole select is disabled.
  const some = await renderGalleryFilter({
    className: "gallery-filter", ariaLabel: "Scope", value: "session", onChange() {},
    tabs: [{ value: "all", label: "All" }, { value: "session", label: "Session", disabled: true }],
  });
  assert.doesNotMatch(some.match(/<select[^>]*>/)![0], /disabled/);
  assert.match(some, /<option value="session"[^>]*disabled=""/);
  const none = await renderGalleryFilter({
    className: "gallery-filter", ariaLabel: "Scope", value: "session", onChange() {},
    tabs: [{ value: "session", label: "Session", disabled: true }],
  });
  assert.match(none.match(/<select[^>]*>/)![0], /disabled/);
  const gallery = readLibraryResultsSource();
  assert.match(gallery, /disabled: !currentSessionId/, "scope filter stays disabled without a session");
});

test("the library's two tabs are one tablist with roving tabindex and arrow keys; the results tab adds none", () => {
  const libraryTabs = readLibraryFile("LibraryTabs.tsx");
  // The kit's Tabs is `role="tablist"` with one `role="tab"` per item, `aria-selected` and a roving tabindex by default (its own contract, ui/form/Tabs.tsx).
  const kitTabs = readFileSync("ui/src/components/ui/form/Tabs.tsx", "utf8");
  assert.match(kitTabs, /pattern = "tablist"/);
  assert.match(kitTabs, /role=\{pattern === "tablist" \? "tablist" : undefined\}/);
  assert.match(libraryTabs, /<Tabs\b/);
  assert.doesNotMatch(libraryTabs, /useTablistKeys|tabIndex=/, "the kit owns the keys and the roving tabindex");
  assert.match(libraryTabs, /panelId: "library-panel"/, "aria-controls comes from the tab's panelId");
  assert.match(readLibraryFile("LibraryShell.tsx"), /id="library-panel" role="tabpanel" aria-label=/);
  assert.doesNotMatch(readLibraryResultsSource().replace(libraryTabs, ""), /role="tablist"/);
});

test("the library is a screen, not a dialog", () => {
  // It used to be a modal over the other screens and marked an initial focus target for the focus hook. As a screen of its
  // own it declares no modal semantics and takes no focus on entry. Phone detail sheets are dialogs within that screen.
  const info = readLibraryFile("ResultsInfo.tsx");
  const src = readLibraryResultsSource().replace(info, "");
  assert.doesNotMatch(src, /role="dialog"|aria-modal|data-modal-initial-focus|useModalFocus/);
  // The phone's details are the kit's Sheet (its own dialog semantics, focus and Escape); a wide screen has a plain panel with none.
  assert.match(info, /if \(phone\) return <Sheet open label=\{t\("library\.infoTitle"\)\} onClose=\{close\}/);
  assert.doesNotMatch(info, /useModalFocus/);
});

test("in-flight progress is announced by progressbar semantics, not a list live region", () => {
  const src = readFileSync("ui/src/components/InFlightList.tsx", "utf8");
  // Each row already exposes role="progressbar" with aria-valuenow/aria-label, so the
  // per-job state is announced on change. Wrapping the list in aria-live on top of that
  // double-announces every tick — with up to 12 parallel jobs it floods the screen
  // reader. This contract is owned by tests/inflight-popup-polish-contract.test.ts and
  // is restated here so the modal/a11y sweep cannot silently reintroduce the overlap.
  assert.match(src, /role="progressbar"/, "progress rows must expose progressbar semantics");
  assert.doesNotMatch(src, /aria-live/, "the list itself must not duplicate live output");
});

test("gallery session loading is announced", () => {
  const src = readLibraryResultsSource();
  // The wait is one note (ResultsEmpty): a polite status wrapped around the kit's empty state, for the date list and the by-session list alike.
  assert.match(src, /role=\{role\} aria-live=\{role === "status" \? "polite" : undefined\}/);
  assert.match(src, /<Note role="status" title=\{t\("gallery\.sessionLoading"\)\}/);
  assert.match(src, /<Note role="alert" title=\{t\("gallery\.sessionLoadFailed"\)\}/);
});
