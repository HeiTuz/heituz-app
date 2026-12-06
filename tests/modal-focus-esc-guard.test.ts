import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Plugin } from "esbuild";
import { loadUiModule } from "./_renderUi.ts";

// The Escape guard of useModalFocus (plan v2 correction 9, decisions E7): a modal does not take an Escape that something else owns.
// The hook is bundled with a few-line stand-in for react (effects run at once, cleanups are kept) and run against a fake document, so
// the test reads the real listener the hook registers. No DOM, no timer: the popovers are plain objects that answer what the check asks.

interface Popover { getAttribute(name: string): string | null; matches(selector: string): boolean; querySelector(selector: string): unknown }
interface Listener { (event: FakeKey): void }
interface FakeKey { key: string; defaultPrevented: boolean; shiftKey: boolean; preventDefault(): void }
interface Hook { (open: boolean, onClose: (reason?: string) => void, options?: object): { current: unknown } }
interface HandOver { (event: object): void }

const REACT_STAND_IN = `
  let ids = 0;
  export const useId = () => "modal-" + (++ids);
  export const useRef = (value) => ({ current: value });
  export const useEffect = (effect) => { (globalThis.__cleanups ??= []).push(effect()); };`;
const reactStandIn: Plugin = {
  name: "react-stand-in",
  setup(build) {
    build.onResolve({ filter: /^react$/ }, () => ({ path: "react", namespace: "react-stand-in" }));
    build.onLoad({ filter: /.*/, namespace: "react-stand-in" }, () => ({ loader: "js", contents: REACT_STAND_IN }));
  },
};

/** An element of the page's `[popover]` list as the check sees it. */
function popover(options: { mode: string; open?: boolean; role?: string; menuInside?: boolean }): Popover {
  return {
    getAttribute: (name) => (name === "popover" ? options.mode : name === "role" ? options.role ?? null : null),
    matches: (selector) => selector === ":popover-open" && options.open !== false,
    querySelector: () => (options.menuInside ? {} : null),
  };
}

const global = globalThis as Record<string, unknown>;
let listeners: Listener[] = [];
let popovers: Popover[] = [];
let useModalFocus: Hook;
let handEscapeToLegacyDialog: HandOver;
const keep: Record<string, unknown> = {};

const press = (key: string, defaultPrevented = false, beforeDispatch?: (event: FakeKey) => void): FakeKey & { prevented: boolean } => {
  const event = { key, defaultPrevented, shiftKey: false, prevented: false, preventDefault() { event.prevented = true; event.defaultPrevented = true; } };
  beforeDispatch?.(event);
  for (const listener of [...listeners]) listener(event);
  return event;
};
const openModal = (closes: string[], name: string) => {
  const before = (globalThis as { __cleanups?: unknown[] }).__cleanups?.length ?? 0;
  useModalFocus(true, (reason) => closes.push(`${name}:${reason}`));
  return () => ((globalThis as { __cleanups?: Array<(() => void) | undefined> }).__cleanups?.[before])?.();
};

describe("useModalFocus Escape guard", () => {
  beforeEach(async () => {
    listeners = [];
    popovers = [];
    delete global.__cleanups;
    for (const name of ["document", "window", "HTMLElement"]) keep[name] = global[name];
    class FakeElement {}
    global.HTMLElement = FakeElement;
    global.window = { requestAnimationFrame: () => 0 };
    global.document = {
      activeElement: null,
      addEventListener: (type: string, listener: Listener) => { if (type === "keydown") listeners.push(listener); },
      removeEventListener: (_type: string, listener: Listener) => { listeners = listeners.filter((item) => item !== listener); },
      querySelectorAll: (selector: string) => (selector === "[popover]" ? popovers : []),
    };
    const loaded = await loadUiModule<{ useModalFocus: Hook; handEscapeToLegacyDialog: HandOver }>(
      'export { useModalFocus } from "./ui/src/hooks/useModalFocus.ts"; export { handEscapeToLegacyDialog } from "./ui/src/lib/insideDialog.ts";', [reactStandIn]);
    useModalFocus = loaded.useModalFocus;
    handEscapeToLegacyDialog = loaded.handEscapeToLegacyDialog;
  });
  afterEach(() => {
    for (const name of ["document", "window", "HTMLElement"]) {
      if (keep[name] === undefined) delete global[name]; else global[name] = keep[name];
    }
  });

  it("closes on a plain Escape and claims the key", () => {
    const closes: string[] = [];
    openModal(closes, "a");
    const event = press("Escape");
    assert.deepEqual(closes, ["a:escape"]);
    assert.equal(event.prevented, true);
  });

  it("ignores a key that is not Escape", () => {
    const closes: string[] = [];
    openModal(closes, "a");
    press("Enter");
    assert.deepEqual(closes, []);
  });

  it("stays open while a menu popover (auto mode) is open, and does not claim the key", () => {
    const closes: string[] = [];
    openModal(closes, "a");
    popovers = [popover({ mode: "auto" })];
    const event = press("Escape");
    assert.deepEqual(closes, []);
    assert.equal(event.prevented, false, "astryx must be left free to close the menu with this press");
    popovers = [];
    press("Escape");
    assert.deepEqual(closes, ["a:escape"], "the next Escape closes the modal");
  });

  it("an empty popover attribute means auto and holds Escape as well", () => {
    const closes: string[] = [];
    openModal(closes, "a");
    popovers = [popover({ mode: "" })];
    press("Escape");
    assert.deepEqual(closes, []);
  });

  it("stays open while an InfoTip or a tooltip (manual, role=tooltip) is shown", () => {
    const closes: string[] = [];
    openModal(closes, "a");
    popovers = [popover({ mode: "manual", role: "tooltip" })];
    press("Escape");
    assert.deepEqual(closes, []);
  });

  it("stays open while a context menu or list in a manual popover is shown", () => {
    const closes: string[] = [];
    openModal(closes, "a");
    popovers = [popover({ mode: "manual", menuInside: true })];
    press("Escape");
    assert.deepEqual(closes, []);
  });

  it("closes while only a toast is shown (manual popover, no menu role), empty viewport included", () => {
    const closes: string[] = [];
    openModal(closes, "a");
    popovers = [popover({ mode: "manual", role: "region" }), popover({ mode: "manual" })];
    const event = press("Escape");
    assert.deepEqual(closes, ["a:escape"]);
    assert.equal(event.prevented, true);
  });

  it("ignores a popover that is not open", () => {
    const closes: string[] = [];
    openModal(closes, "a");
    popovers = [popover({ mode: "auto", open: false })];
    press("Escape");
    assert.deepEqual(closes, ["a:escape"]);
  });

  it("stays open when another handler already took the key", () => {
    const closes: string[] = [];
    openModal(closes, "a");
    const event = press("Escape", true);
    assert.deepEqual(closes, []);
    assert.equal(event.prevented, false);
  });

  it("takes a prevented Escape that an astryx dialog handed to it, for that press only", () => {
    const closes: string[] = [];
    openModal(closes, "legacy");
    const handed = press("Escape", true, (event) => handEscapeToLegacyDialog(event));
    assert.deepEqual(closes, ["legacy:escape"], "astryx prevented it and left it to this dialog: a dialog that cannot be closed is the failure");
    assert.equal(handed.prevented, true);
    closes.length = 0;
    press("Escape", true);
    assert.deepEqual(closes, [], "the next prevented press is somebody else's again");
  });

  it("an open menu still holds a press that was handed over", () => {
    const closes: string[] = [];
    openModal(closes, "legacy");
    popovers = [popover({ mode: "auto" })];
    press("Escape", true, (event) => handEscapeToLegacyDialog(event));
    assert.deepEqual(closes, []);
  });

  it("an engine without :popover-open leaves the modal closable", () => {
    const closes: string[] = [];
    openModal(closes, "a");
    popovers = [{ getAttribute: () => "auto", matches: () => { throw new SyntaxError("unsupported selector"); }, querySelector: () => null }];
    press("Escape");
    assert.deepEqual(closes, ["a:escape"]);
  });

  it("only the topmost of two modals receives Escape, and the one under it after the top has gone", () => {
    const closes: string[] = [];
    openModal(closes, "under");
    const closeTop = openModal(closes, "top");
    press("Escape");
    assert.deepEqual(closes, ["top:escape"]);
    closeTop();
    press("Escape");
    assert.deepEqual(closes, ["top:escape", "under:escape"]);
  });
});
