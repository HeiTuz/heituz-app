import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Plugin } from "esbuild";
import { loadUiModule } from "./_renderUi.ts";

// The feedback and overlay primitives of ui/src/components/ui, rendered on the server under both providers the app has: the root one and the
// one for a React root outside the tree (the partial-edit dialog). Wording is not pinned; what is pinned is structure: which element carries the
// class and the test id, what is in the page while an overlay is closed, which role a tone announces with, what a progress bar must not do.

const ROOT = join(import.meta.dirname, "..");
const TONES = ["error", "warning", "done", "info", "progress", "stalled"] as const;

const ENTRY = `
  import { createElement as h } from "react";
  import { renderToStaticMarkup } from "react-dom/server";
  import AstryxProvider, { DetachedAstryxProvider } from "./ui/src/theme/AstryxProvider.tsx";
  import * as ui from "./ui/src/components/ui/feedback/index.ts";
  import * as overlay from "./ui/src/components/ui/overlay/index.ts";
  import { registerOpenModal, openModalCount } from "./ui/src/components/ui/overlay/openModals.ts";
  import { createLayeredDismiss, legacyAboveOf } from "./ui/src/components/ui/overlay/layeredClose.ts";
  import { escapeHeldElsewhere } from "./ui/src/lib/insideDialog.ts";
  import { uiStatusLabel } from "./ui/src/i18n/uiStatus.ts";

  const noop = () => {};
  const open = { open: true, onClose: noop };
  const shut = { open: false, onClose: noop };
  const cases = {
    ...Object.fromEntries(${JSON.stringify(TONES)}.map((tone) => [\`note-\${tone}\`, () => h(ui.StatusNote, { tone, title: "제목 하나", className: "app-note", "data-testid": "note-x" }, "본문 하나")])),
    "note-blocking": () => h(ui.StatusNote, { tone: "error", blocking: true, "data-testid": "note-b" }, "차단"),
    "note-progress-count": () => h(ui.StatusNote, { tone: "progress", value: 3, max: 8, "data-testid": "note-p" }),
    ...Object.fromEntries(${JSON.stringify(TONES)}.map((tone) => [\`mark-\${tone}\`, () => h(ui.StatusMark, { tone, className: "app-mark", "data-testid": "mark-x" })])),
    "mark-override": () => h(ui.StatusMark, { tone: "error", label: "실패 3개" }),
    notice: () => h(ui.Notice, { tone: "warning", title: "배너 제목", className: "app-notice", "data-testid": "notice-x" }, "배너 설명"),
    "notice-blocking": () => h(ui.Notice, { tone: "error", blocking: true, title: "차단 배너", "data-testid": "notice-b" }),
    empty: () => h(ui.EmptyState, { title: "비어 있음", description: "설명 한 줄", className: "app-empty", "data-testid": "empty-x", actions: h("button", { type: "button" }, "행동") }),
    skeleton: () => h(ui.Skeleton, { width: 120, height: 16, className: "app-skeleton", "data-testid": "skeleton-x" }),
    progress: () => h(ui.Progress, { label: "진행 이름", value: 40, max: 100, className: "app-progress", "data-testid": "progress-x" }),
    "progress-indeterminate": () => h(ui.Progress, { label: "진행 이름", indeterminate: true, labelHidden: true, "data-testid": "progress-i" }),
    spinner: () => h(ui.Spinner, { label: "불러오는 중", "data-testid": "spinner-x" }),
    dot: () => h(ui.StatusDot, { variant: "success", label: "연결됨", "data-testid": "dot-x" }),
    "modal-open": () => h(overlay.Modal, { ...open, label: "이름 하나", className: "app-modal", "data-testid": "modal-x" }, h("p", null, "모달 본문")),
    "modal-labelledby": () => h(overlay.Modal, { ...open, labelledBy: "title-1" }, h("h2", { id: "title-1" }, "모달 제목")),
    "modal-described": () => h(overlay.Modal, { ...open, labelledBy: "title-1", describedBy: "desc-1" }, h("h2", { id: "title-1" }, "모달 제목"), h("p", { id: "desc-1" }, "모달 설명")),
    "modal-closed": () => h(overlay.Modal, { ...shut, label: "이름 하나" }, h("p", null, "모달 본문")),
    "confirm-open": () => h(overlay.ConfirmDialog, { ...open, onConfirm: noop, onCancel: noop, title: "확인 제목", body: "확인 본문", confirmLabel: "지우기", cancelLabel: "그만두기", destructive: true, className: "app-confirm", "data-testid": "confirm-x" }),
    "confirm-closed": () => h(overlay.ConfirmDialog, { ...shut, onConfirm: noop, onCancel: noop, title: "확인 제목", body: "확인 본문", confirmLabel: "지우기", cancelLabel: "그만두기" }),
    "sheet-open": () => h(overlay.Sheet, { ...open, label: "시트 이름", className: "app-sheet", "data-testid": "sheet-x" }, h("p", null, "시트 본문")),
    "sheet-closed": () => h(overlay.Sheet, { ...shut, label: "시트 이름" }, h("p", null, "시트 본문")),
    infotip: () => h(overlay.InfoTip, { label: "대상", className: "app-infotip", "data-testid": "infotip-x" }, "도움말 본문"),
  };
  const providers = { root: AstryxProvider, detached: DetachedAstryxProvider };
  export const names = Object.keys(cases);
  export const html = (provider, name) => renderToStaticMarkup(h(providers[provider], null, cases[name]()));
  export const label = uiStatusLabel;
  export const reexports = {
    drawer: typeof overlay.Drawer, popover: typeof overlay.Popover, hoverCard: typeof overlay.HoverCard, useAnyModalOpen: typeof overlay.useAnyModalOpen,
    toast: typeof overlay.useToast, spinner: typeof ui.Spinner, dot: typeof ui.StatusDot,
  };
  export const anyModalOpenOnServer = () => {
    let seen = null;
    const Probe = () => { seen = overlay.useAnyModalOpen(); return null; };
    renderToStaticMarkup(h(Probe));
    return seen;
  };
  export const registry = { registerOpenModal, openModalCount };
  export { createLayeredDismiss, legacyAboveOf, escapeHeldElsewhere };
`;

type Render = {
  names: string[];
  html: (provider: "root" | "detached", name: string) => string;
  label: (locale: string, tone: string) => string;
  reexports: Record<string, string>;
  anyModalOpenOnServer: () => boolean;
  registry: { registerOpenModal: () => () => void; openModalCount: () => number };
  legacyAboveOf: (before: ReadonlySet<unknown>, current: readonly unknown[]) => boolean;
  escapeHeldElsewhere: (event: { defaultPrevented: boolean }, doc: { querySelectorAll: (selector: string) => ArrayLike<never> }) => boolean;
  createLayeredDismiss: (read: () => { onClose: (reason: string) => void; escapeCloses: boolean }, env: { currentEvent: () => unknown; legacyModalAbove: () => boolean; afterDispatch: (run: () => void) => void }) => {
    fromLegacyStack: (reason?: string) => void;
    fromAstryx: (open: boolean) => unknown;
  };
};

// The root provider reads the theme mode through useTheme, a useSyncExternalStore with no server snapshot, so React refuses to render it on the
// server. The mode is not what is under test: a stand-in with a fixed mode lets both providers render.
const themeStandIn: Plugin = { name: "theme-stand-in", setup(build) {
  build.onResolve({ filter: /hooks\/useTheme$/ }, () => ({ path: "use-theme", namespace: "theme-stand-in" }));
  build.onLoad({ filter: /.*/, namespace: "theme-stand-in" }, () => ({ loader: "js", contents: 'export const resolveTheme = (mode) => (mode === "dark" ? "dark" : "light"); export const useTheme = () => ({ mode: "light", setMode() {} });' }));
} };

let rendered: Render;
before(async () => { rendered = await loadUiModule<Render>(ENTRY, [themeStandIn]); });

const PROVIDERS = ["root", "detached"] as const;
/** The root provider draws its own wrapper element (astryx's root <Theme>); the detached one draws none. What is under test is what sits inside. */
const THEME_WRAPPER = /^<div class="[^"]*" data-astryx-theme="imggen2" data-theme="[a-z]+">([\s\S]*)<\/div>$/;
const view = (provider: "root" | "detached", name: string): string => {
  const markup = rendered.html(provider, name);
  return provider === "root" ? (THEME_WRAPPER.exec(markup)?.[1] ?? assert.fail(`${name}: the root provider's wrapper is gone`)) : markup;
};
const text = (markup: string) => markup.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
/** The opening tag of the first element whose attributes contain `needle`. */
const tagWith = (markup: string, needle: string) => markup.match(new RegExp(`<[a-z0-9]+\\b[^>]*${needle}[^>]*>`))?.[0] ?? "";

describe("every feedback and overlay primitive renders under both providers", () => {
  for (const provider of PROVIDERS) {
    it(`${provider}: nothing throws and each case yields markup or, for a closed overlay, none`, () => {
      for (const name of rendered.names) {
        const markup = view(provider, name);
        if (name.endsWith("-closed")) assert.equal(markup, "", `${name} must leave nothing in the page`);
        else assert.ok(markup.length > 0, `${name} rendered nothing`);
      }
    });
  }

  it("the same primitive gives the same markup under the root and the detached provider", () => {
    for (const name of rendered.names) {
      // The two providers differ in context, not in what a component draws: ids from useId are the only thing allowed to differ.
      const strip = (markup: string) => markup.replace(/_R_[0-9a-zA-Z]+_/g, "_R_");
      assert.equal(strip(view("detached", name)), strip(view("root", name)), name);
    }
  });
});

describe("StatusNote and StatusMark", () => {
  for (const provider of PROVIDERS) {
    it(`${provider}: every tone has an icon and a visible, non-empty word`, () => {
      for (const tone of TONES) {
        const note = view(provider, `note-${tone}`);
        assert.match(note, /<svg\b[^>]*class="[^"]*ui-status-note__icon/, `${tone} note has no icon`);
        assert.ok(note.includes(rendered.label("ko", tone)), `${tone} note does not show its word`);
        const mark = view(provider, `mark-${tone}`);
        assert.match(mark, /<svg\b[^>]*class="[^"]*ui-status-mark__icon/, `${tone} mark has no icon`);
        assert.ok(text(mark).includes(rendered.label("ko", tone)), `${tone} mark does not show its word`);
      }
    });

    it(`${provider}: roles are the tone's own: an error is an alert, a done note a status, progress is busy`, () => {
      assert.match(tagWith(view(provider, "note-error"), 'data-tone="error"'), /role="alert"/);
      assert.match(tagWith(view(provider, "note-done"), 'data-tone="done"'), /role="status"/);
      assert.match(tagWith(view(provider, "note-progress"), 'data-tone="progress"'), /aria-busy="true"/);
      for (const tone of ["warning", "info", "stalled"]) assert.doesNotMatch(tagWith(view(provider, `note-${tone}`), `data-tone="${tone}"`), /role=/, `${tone} must not claim a live role`);
      assert.doesNotMatch(view(provider, "note-info"), /aria-busy/);
    });

    it(`${provider}: the class name and the test id sit on the root, and a blocking error says so`, () => {
      const root = tagWith(view(provider, "note-warning"), 'data-tone="warning"');
      assert.match(root, /class="ui-status-note app-note"/);
      assert.match(root, /data-testid="note-x"/);
      assert.match(tagWith(view(provider, "mark-done"), 'data-tone="done"'), /class="ui-status-mark app-mark"[^>]*data-testid="mark-x"|data-testid="mark-x"[^>]*class="ui-status-mark app-mark"/);
      assert.match(tagWith(view(provider, "note-blocking"), 'data-tone="error"'), /data-blocking="true"/);
      assert.doesNotMatch(tagWith(view(provider, "note-error"), 'data-tone="error"'), /data-blocking/);
    });

    it(`${provider}: progress shows n/m and a percentage in the machine face; a label can replace a mark's word`, () => {
      assert.match(view(provider, "note-progress-count"), /<span class="ui-status-note__count">3\/8 · 38%<\/span>/);
      const override = text(view(provider, "mark-override"));
      assert.ok(override.includes("실패 3개") && !override.includes(rendered.label("ko", "error")), "the override replaces the tone's word");
    });
  }
});

describe("Notice, EmptyState, Skeleton, Progress", () => {
  for (const provider of PROVIDERS) {
    it(`${provider}: Notice carries the class, test id and tone on its root, with the title and the description in the page`, () => {
      const notice = view(provider, "notice");
      const root = tagWith(notice, 'data-tone="warning"');
      assert.match(root, /ui-notice app-notice/);
      assert.match(root, /data-testid="notice-x"/);
      assert.ok(text(notice).includes("배너 제목") && text(notice).includes("배너 설명"));
      assert.match(view(provider, "notice-blocking"), /role="alert"/);
      assert.match(tagWith(view(provider, "notice-blocking"), 'data-tone="error"'), /data-blocking="true"/);
    });

    it(`${provider}: EmptyState and Skeleton keep the class and the test id on the root; the skeleton is hidden from assistive technology`, () => {
      const empty = view(provider, "empty");
      assert.match(tagWith(empty, 'data-testid="empty-x"'), /app-empty/);
      assert.ok(text(empty).includes("비어 있음") && text(empty).includes("설명 한 줄") && text(empty).includes("행동"));
      const skeleton = tagWith(view(provider, "skeleton"), 'data-testid="skeleton-x"');
      assert.match(skeleton, /app-skeleton/);
      assert.match(skeleton, /aria-hidden="true"/);
    });

    it(`${provider}: Progress is a progressbar with its value, keeps class and test id, and is never a live region`, () => {
      for (const name of ["progress", "progress-indeterminate"]) {
        const markup = view(provider, name);
        assert.match(markup, /role="progressbar"/, name);
        assert.doesNotMatch(markup, /aria-live/, `${name} must not announce every tick`);
        assert.doesNotMatch(markup, /role="(?:alert|status)"/, name);
      }
      const bar = view(provider, "progress");
      assert.match(bar, /aria-valuenow="40"/);
      assert.match(tagWith(bar, 'data-testid="progress-x"'), /app-progress/);
    });

    it(`${provider}: Spinner and StatusDot are astryx's own, named`, () => {
      assert.match(view(provider, "spinner"), /role="progressbar"/);
      assert.match(view(provider, "dot"), /data-testid="dot-x"/);
    });
  }
});

describe("Modal, ConfirmDialog, Sheet, InfoTip", () => {
  for (const provider of PROVIDERS) {
    it(`${provider}: an open Modal is a named dialog with the class and test id on the dialog itself`, () => {
      const modal = view(provider, "modal-open");
      const dialog = tagWith(modal, 'role="dialog"');
      assert.match(dialog, /^<dialog\b/, "the root is a native dialog");
      assert.match(dialog, /role="dialog"/);
      assert.match(dialog, /aria-label="이름 하나"/);
      assert.match(dialog, /app-modal/);
      assert.match(dialog, /data-testid="modal-x"/);
      assert.ok(text(modal).includes("모달 본문"));
      assert.match(tagWith(view(provider, "modal-labelledby"), 'role="dialog"'), /aria-labelledby="title-1"/);
      assert.doesNotMatch(tagWith(view(provider, "modal-labelledby"), 'role="dialog"'), /aria-describedby/, "no description is claimed unless one is given");
      assert.match(tagWith(view(provider, "modal-described"), 'role="dialog"'), /aria-describedby="desc-1"/, "describedBy reaches the dialog, which is what a screen reader reads the question from");
    });

    it(`${provider}: a closed Modal, ConfirmDialog and Sheet leave no text in the page`, () => {
      for (const name of ["modal-closed", "confirm-closed", "sheet-closed"]) assert.equal(text(view(provider, name)), "", name);
    });

    it(`${provider}: an open ConfirmDialog shows its question and both answers; an open Sheet is named`, () => {
      const confirm = view(provider, "confirm-open");
      const words = text(confirm);
      for (const word of ["확인 제목", "확인 본문", "지우기", "그만두기"]) assert.ok(words.includes(word), word);
      assert.match(tagWith(confirm, 'role="alertdialog"'), /app-confirm/);
      assert.match(tagWith(confirm, 'role="alertdialog"'), /data-testid="confirm-x"/);
      const sheet = view(provider, "sheet-open");
      assert.match(sheet, /aria-label="시트 이름"/);
      assert.ok(text(sheet).includes("시트 본문"));
      assert.match(sheet, /app-sheet/);
      assert.match(sheet, /data-testid="sheet-x"/);
    });

    it(`${provider}: an InfoTip has its button in the page and its explanation not until it is shown`, () => {
      const tip = view(provider, "infotip");
      assert.match(tip, /<button\b[^>]*aria-label="[^"]+"/);
      assert.ok(!text(tip).includes("도움말 본문"), "the explanation must not be in the page while hidden");
      assert.match(tagWith(tip, 'data-testid="infotip-x"'), /^<span\b[^>]*ui-info-tip app-infotip/);
    });
  }

  it("Drawer, Popover and HoverCard are re-exported as they are, next to the hooks", () => {
    for (const key of ["drawer", "popover", "hoverCard"]) assert.ok(rendered.reexports[key] === "function" || rendered.reexports[key] === "object", key);
    assert.equal(rendered.reexports.useAnyModalOpen, "function");
    assert.equal(rendered.reexports.toast, "function");
  });
});

describe("useAnyModalOpen's registry", () => {
  it("is false on the server, and the open-modal count follows register and release, releasing once", () => {
    assert.equal(rendered.anyModalOpenOnServer(), false);
    const base = rendered.registry.openModalCount();
    const release = rendered.registry.registerOpenModal();
    const releaseSecond = rendered.registry.registerOpenModal();
    assert.equal(rendered.registry.openModalCount(), base + 2);
    release();
    release();
    assert.equal(rendered.registry.openModalCount(), base + 1, "a second release of the same registration changes nothing");
    releaseSecond();
    assert.equal(rendered.registry.openModalCount(), base);
  });
});

describe("one Escape closes one layer (createLayeredDismiss)", () => {
  const press = (type: string) => ({ type }) as unknown;
  /** A dialog with a scripted environment: the event being dispatched, whether a legacy dialog sits above it, and a queue standing in for "after the dispatch". */
  function dialog(options: { escapeCloses?: boolean; legacyAbove?: boolean } = {}) {
    const closed: string[] = [];
    const queued: Array<() => void> = [];
    let current: unknown = null;
    const dismiss = rendered.createLayeredDismiss(() => ({ onClose: (reason) => closed.push(reason), escapeCloses: options.escapeCloses ?? true }), {
      currentEvent: () => current, legacyModalAbove: () => options.legacyAbove ?? false, afterDispatch: (run: () => void) => queued.push(run),
    });
    return {
      closed, dismiss,
      during: (event: unknown, run: () => void) => { current = event; run(); current = null; },
      afterDispatch: () => { for (const run of queued.splice(0)) run(); },
    };
  }

  it("closes once per Escape when astryx names it, whether or not the shared stack's own close call also arrives, and only after the dispatch", () => {
    for (const alsoLegacy of [false, true]) {
      const { closed, dismiss, during, afterDispatch } = dialog();
      during(press("keydown"), () => { dismiss.fromAstryx(false); if (alsoLegacy) dismiss.fromLegacyStack("escape"); });
      assert.deepEqual(closed, [], "the close must wait until every listener has heard the press, so a dialog beneath is not promoted mid-press");
      afterDispatch();
      assert.deepEqual(closed, ["escape"], alsoLegacy ? "with the shared stack's call" : "astryx alone");
    }
  });

  it("does not close from the shared stack's call alone: a menu or tooltip inside the dialog takes the press first", () => {
    const { closed, dismiss, during, afterDispatch } = dialog();
    during(press("keydown"), () => dismiss.fromLegacyStack("escape"));
    afterDispatch();
    assert.deepEqual(closed, []);
  });

  it("leaves the press to a legacy dialog opened over it, and closes on the next one once that is gone", () => {
    const over = dialog({ legacyAbove: true });
    over.during(press("keydown"), () => over.dismiss.fromAstryx(false));
    over.afterDispatch();
    assert.deepEqual(over.closed, []);
    const alone = dialog();
    alone.during(press("keydown"), () => alone.dismiss.fromAstryx(false));
    alone.afterDispatch();
    assert.deepEqual(alone.closed, ["escape"]);
  });

  it("hands the press to the legacy dialog above it, so that dialog's own guard takes an Escape astryx has already prevented", () => {
    const nothingOpen = { querySelectorAll: () => [] as never[] };
    const prevented = (type: string) => ({ type, defaultPrevented: true });
    // Without the hand-over an Escape astryx prevented reads as "another layer took it": neither dialog would close and the user is stuck.
    const alone = dialog();
    const lone = prevented("keydown");
    alone.during(lone, () => alone.dismiss.fromAstryx(false));
    assert.equal(rendered.escapeHeldElsewhere(lone, nothingOpen), true, "no legacy dialog above: the prevented press stays held");
    for (const required of [false, true]) {
      const over = dialog({ legacyAbove: true, escapeCloses: !required });
      const event = prevented("keydown");
      over.during(event, () => over.dismiss.fromAstryx(false));
      assert.equal(rendered.escapeHeldElsewhere(event, nothingOpen), false, required ? "also for a dialog that must be answered" : "the legacy dialog may take it");
      assert.equal(rendered.escapeHeldElsewhere(prevented("keydown"), nothingOpen), true, "the hand-over is that press only, not the next one");
    }
    const open = { querySelectorAll: () => [{ getAttribute: () => "auto", matches: () => true, querySelector: () => null }] as never[] };
    const over = dialog({ legacyAbove: true });
    const event = prevented("keydown");
    over.during(event, () => over.dismiss.fromAstryx(false));
    assert.equal(rendered.escapeHeldElsewhere(event, open), true, "an open menu or popover still holds the press");
  });

  it("a legacy dialog that was replaced in place is not a dialog opened over the primitive; a new one is, even when another closes", () => {
    const [a, b, c] = [{}, {}, {}];
    assert.equal(rendered.legacyAboveOf(new Set([a]), [a]), false, "nothing changed");
    assert.equal(rendered.legacyAboveOf(new Set([a]), [b]), false, "the same dialog under a new element");
    assert.equal(rendered.legacyAboveOf(new Set(), [b]), true, "a dialog opened");
    assert.equal(rendered.legacyAboveOf(new Set([a]), [a, b]), true, "a dialog opened over one that was there");
    assert.equal(rendered.legacyAboveOf(new Set([a, b]), [a, c, {}]), true, "two new ones for one that went");
    assert.equal(rendered.legacyAboveOf(new Set([a]), []), false, "a dialog that was there is gone");
  });

  it("ignores Escape entirely for a dialog that must be answered", () => {
    const { closed, dismiss, during, afterDispatch } = dialog({ escapeCloses: false });
    during(press("keydown"), () => { dismiss.fromAstryx(false); dismiss.fromLegacyStack("escape"); });
    afterDispatch();
    assert.deepEqual(closed, []);
  });

  it("passes a press on the scrim and a close with no event straight through, the browser's own close request as Escape, and ignores an open request", () => {
    const { closed, dismiss, during, afterDispatch } = dialog();
    during(press("click"), () => dismiss.fromAstryx(false));
    dismiss.fromAstryx(false);
    dismiss.fromLegacyStack("closeButton");
    dismiss.fromAstryx(true);
    assert.deepEqual(closed, ["outsidePointer", "programmatic", "closeButton"]);
    during(press("cancel"), () => dismiss.fromAstryx(false));
    afterDispatch();
    assert.deepEqual(closed, ["outsidePointer", "programmatic", "closeButton", "escape"]);
  });
});

describe("the stylesheets of the primitives", () => {
  const sheets = ["ui-feedback.css", "ui-overlay.css"].map((name) => ({ name, css: readFileSync(join(ROOT, "ui", "src", "styles", name), "utf8").replace(/\/\*[\s\S]*?\*\//g, "") }));

  it("use the app's tokens only: no astryx selector, no astryx token, no colour literal, no radius, no gradient", () => {
    for (const { name, css } of sheets) {
      assert.doesNotMatch(css, /\.astryx-|\[data-astryx/, `${name} reaches into astryx`);
      assert.doesNotMatch(css, /var\(--(?:color|radius|spacing)-/, `${name} reads an astryx token`);
      assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(|\boklch\(/i, `${name} holds a colour literal`);
      assert.doesNotMatch(css, /border-radius|gradient\(/, `${name} declares a radius or a gradient`);
    }
  });

  it("every rule has a class in its selector (a bare element rule outranks astryx's layers)", () => {
    for (const { name, css } of sheets) {
      for (const match of css.matchAll(/(^|\})\s*([^{}@]+)\{/g)) {
        for (const selector of match[2].split(",")) assert.match(selector.trim(), /\./, `${name}: "${selector.trim()}" has no class`);
      }
    }
  });
});
