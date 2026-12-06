import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { readSourceTree } from "./_readTree.mjs";
import { readLibraryResultsSource } from "./_librarySource.mjs";
import { screenLayoutOf } from "../ui/src/lib/screenLayout.ts";
import { settingsBackLabel } from "../ui/src/i18n/uiFirstRun.ts";
import type { UIMode } from "../ui/src/types.ts";

const root = process.cwd();

function readSource(path) {
  return readSourceTree(path);
}

describe("gallery navigation UX contract", () => {
  it("navigates focused generated images with arrow keys only on the viewer itself", () => {
    const canvas = readSource("ui/src/components/Canvas.tsx");
    const domEvents = readSource("ui/src/lib/domEvents.ts");
    const ko = readSource("ui/src/i18n/ko.json");
    const en = readSource("ui/src/i18n/en.json");
    const css = readSource("ui/src/index.css");

    assert.match(canvas, /isEditableTarget/);
    assert.match(canvas, /selectHistoryShortcutTarget/);
    assert.doesNotMatch(canvas, /selectImage/);
    assert.match(canvas, /event\.key !== "ArrowLeft"/);
    assert.match(canvas, /event\.key !== "Home"/);
    assert.match(canvas, /event\.key === "Delete" \|\| event\.key === "Backspace"/);
    assert.match(canvas, /event\.shiftKey/);
    assert.match(canvas, /permanentlyDeleteHistoryItemByShortcut\(currentImage\)/);
    assert.match(canvas, /trashHistoryItem\(currentImage\)/);
    assert.match(canvas, /event\.target !== event\.currentTarget/);
    assert.match(canvas, /tabIndex=\{0\}/);
    assert.match(canvas, /onKeyDown=\{handleViewerKeyDown\}/);
    assert.match(canvas, /className="result-container visible"/);
    assert.match(canvas, /aria-label=\{t\("canvas\.imageViewerAria"\)\}/);
    assert.match(domEvents, /HTMLInputElement/);
    assert.match(domEvents, /HTMLTextAreaElement/);
    assert.match(domEvents, /HTMLSelectElement/);
    assert.match(domEvents, /HTMLButtonElement/);
    assert.match(domEvents, /isContentEditable/);
    assert.match(css, /\.result-container:focus-visible/);
    assert.match(ko, /imageViewerAria/);
    assert.match(en, /imageViewerAria/);
  });

  it("restores Gallery position by selected item with scrollTop fallback", () => {
    const gallery = readLibraryResultsSource();
    const imageTile = readSource("ui/src/components/GalleryImageTile.tsx");
    const navigation = readSource("ui/src/lib/galleryNavigation.ts");
    for (const name of readdirSync(join(root, "ui/src/components/library"))) {
      const lineCount = readFileSync(join(root, "ui/src/components/library", name), "utf8").split("\n").length;
      assert.ok(lineCount < 500, `library/${name} should stay under 500 lines, got ${lineCount}`);
    }
    assert.match(gallery, /useLayoutEffect/);
    assert.match(gallery, /useRef/);
    assert.match(gallery, /scrollRef/);
    assert.match(gallery, /itemRefs/);
    assert.match(gallery, /Record<string, HTMLElement \| null>/);
    assert.match(gallery, /lastScrollTopRef/);
    assert.match(gallery, /getGalleryItemKey/);
    assert.match(gallery, /scrollIntoView\(\{ block: "center" \}\)/);
    assert.match(gallery, /lastScrollTopRef\.current/);
    assert.match(gallery, /totalVisible/);
    assert.match(gallery, /visibleSessionGroups\.length/);
    assert.match(gallery, /visibleLoose\.length/);
    assert.match(gallery, /dateGroups\.length/);
    assert.match(gallery, /GalleryImageTile/);
    assert.match(imageTile, /itemRef: \(node: HTMLElement \| null\) => void/);
    assert.match(imageTile, /onSelect: \(item: GenerateItem\) => void/);
    assert.match(imageTile, /draggable/);
    assert.match(imageTile, /application\/imggen2-ref/);
    assert.match(navigation, /export function getGalleryItemKey/);
  });

  it("drops dragged video items as last-frame references instead of raw video references", () => {
    const composer = readSource("ui/src/components/PromptComposer.tsx");
    assert.match(composer, /application\/imggen2-ref/);
    assert.match(composer, /continueFromItem/);

    const shared = readSource("ui/src/lib/continueFromItem.ts");
    assert.match(shared, /isVideoItem/);
    assert.match(shared, /extractLastFrame/);
    // The picture goes into the tray as a stored result (origin "result"), so the chip can name the file it came from.
    assert.match(shared, /addTrayAttachments\(\[\{ dataUrl, mimeType, origin: "result"/);
    assert.match(shared, /compressReferenceSource\(resolveModelReferenceSrc/);
    assert.ok(shared.indexOf("const dataUrl = await prepareContinuation") < shared.indexOf("store.clearReferences()"));
  });

  it("keeps canvas versions internal instead of showing them in gallery surfaces", () => {
    const gallery = readLibraryResultsSource();
    const historyStrip = readSource("ui/src/components/HistoryStrip.tsx");
    const navigation = readSource("ui/src/lib/galleryNavigation.ts");

    assert.match(navigation, /export function isGalleryVisibleItem/);
    assert.match(navigation, /return !item\.canvasVersion/);
    assert.match(navigation, /export function uniqueGalleryItems/);
    assert.match(gallery, /uniqueGalleryItems\(history\.filter\(isGalleryVisibleItem\)\)/);
    assert.match(gallery, /galleryHistory\.filter/);
    assert.match(gallery, /uniqueGalleryItems\(s\.items\.filter\(isGalleryVisibleItem\)\.map\(toItem\)\)/);
    assert.match(gallery, /uniqueGalleryItems\(page\.loose\.filter\(isGalleryVisibleItem\)\.map\(toItem\)\)/);
    assert.match(gallery, /hasAny = galleryHistory\.length > 0/);
    assert.match(historyStrip, /getGalleryItemKey/);
    assert.match(historyStrip, /isGalleryVisibleItem/);
    assert.match(historyStrip, /uniqueGalleryItems/);
    assert.match(historyStrip, /uniqueGalleryItems\(history\.filter\(isGalleryVisibleItem\)\)/);
    assert.doesNotMatch(historyStrip, /function getHistoryItemKey/);
    assert.match(historyStrip, /const visibleHistory = useMemo\(/);
    assert.match(historyStrip, /visibleHistory\.map/);
  });

  it("maps vertical wheel input to horizontal thumbnail scrolling safely", () => {
    const wheel = readSource("ui/src/lib/horizontalWheel.ts");
    const historyStrip = readSource("ui/src/components/HistoryStrip.tsx");
    const css = readSource("ui/src/index.css");

    assert.match(wheel, /scrollWidth <= el\.clientWidth/);
    assert.match(wheel, /Math\.abs\(event\.deltaY\) > Math\.abs\(event\.deltaX\)/);
    assert.match(wheel, /atStart/);
    assert.match(wheel, /atEnd/);
    assert.match(wheel, /preventDefault\(\)/);
    assert.match(wheel, /scrollLeft \+= event\.deltaY/);
    assert.match(historyStrip, /onWheel=\{handleHorizontalWheel\}/);
    assert.match(css, /\.history-strip[\s\S]*overscroll-behavior-inline: contain/);
  });

  it("renders the compact gallery strip with rail and horizontal layout options", () => {
    const historyStrip = readSource("ui/src/components/HistoryStrip.tsx");
    const settings = readSource("ui/src/components/SettingsWorkspace.tsx");
    const toggle = readSource("ui/src/components/HistoryStripLayoutToggle.tsx");
    const store = readSource("ui/src/store/useAppStore.ts");
    const registry = readSource("ui/src/store/persistenceRegistry.ts");
    const types = readSource("ui/src/types.ts");
    const ko = readSource("ui/src/i18n/ko.json");
    const en = readSource("ui/src/i18n/en.json");
    const css = readSource("ui/src/index.css");
    const appRule = /\.app\s*\{[^}]*\}/s.exec(css)?.[0] ?? "";
    const rightPanelRule =
      [...css.matchAll(/^\.right-panel\s*\{[^}]*\}/gm)].find((match) =>
        match[0].includes("height: 100dvh"),
      )?.[0] ?? "";
    const historyRule =
      [...css.matchAll(/\.history-strip\s*\{[^}]*\}/gs)].find((match) =>
        match[0].includes("flex-direction: column"),
      )?.[0] ?? "";
    const horizontalRule = /\.history-strip--horizontal\s*\{[^}]*\}/s.exec(css)?.[0] ?? "";
    const sidebarRule = /\.history-strip--sidebar\s*\{[^}]*\}/s.exec(css)?.[0] ?? "";
    const addRule = /\.history-thumb--add\s*\{[^}]*\}/s.exec(css)?.[0] ?? "";
    const responsiveBlock = css;

    // The strip is the create screen's (CreateWorkspace, the workflow side panel). App mounts none of it and carries no wrapper modifier for it,
    // and the shell parts that only existed around it (the old sidebar column, the phone top bar, the compose sheet) are gone.
    const appOnly = readFileSync(join(root, "ui/src/App.tsx"), "utf8");
    for (const dead of [/HistoryStrip/, /components\/Sidebar"/, /MobileAppBar/, /MobileComposeSheet/, /MobileSettingsToggle/, /app--history-/, /historyStripLayout/]) {
      assert.doesNotMatch(appOnly, dead);
    }
    assert.match(appOnly, /<NavRail \/>\s*\{\/\* A screen that cannot be drawn/);
    for (const file of ["themes", "responsive-layout", "classic-workspace", "agent-workspace", "canvas-viewer"]) {
      assert.doesNotMatch(readSource(`ui/src/styles/${file}.css`), /app--history-/, file);
    }

    assert.match(appRule, /--gallery-rail-w:\s*clamp\(61px,\s*6vw,\s*95px\)/);
    assert.match(appRule, /grid-template-columns:\s*var\(--nav-rail-w\) 260px var\(--gallery-rail-w\) minmax\(0,\s*1fr\) auto/);
    assert.match(rightPanelRule, /width:\s*var\(--right-panel-w,\s*266px\)/);
    assert.match(historyRule, /flex-direction:\s*column/);
    assert.match(historyRule, /overflow-y:\s*auto/);
    assert.match(historyRule, /overflow-x:\s*hidden/);
    assert.match(horizontalRule, /flex-direction:\s*row/);
    assert.match(horizontalRule, /overflow-x:\s*auto/);
    assert.match(horizontalRule, /border-bottom:\s*1px solid var\(--border\)/);
    assert.match(sidebarRule, /flex-direction:\s*row/);
    assert.match(sidebarRule, /border-top:\s*1px solid var\(--border\)/);
    assert.match(sidebarRule, /border-right:\s*1px solid var\(--border\)/);
    assert.match(addRule, /top:\s*0/);

    assert.match(responsiveBlock, /grid-template-rows:\s*auto auto 1fr/);
    assert.match(responsiveBlock, /\.history-strip\s*\{[\s\S]*flex-direction:\s*row/);
    assert.match(responsiveBlock, /\.history-strip\s*\{[\s\S]*overflow-x:\s*auto/);
    assert.match(responsiveBlock, /\.history-thumb--add\s*\{[\s\S]*left:\s*0/);

    assert.match(types, /export type HistoryStripLayout = "rail" \| "horizontal" \| "sidebar"/);
    assert.match(store, /historyStripLayout:\s*HistoryStripLayout/);
    assert.match(store, /loadHistoryStripLayout/);
    assert.match(store + registry, /imggen2\.historyStripLayout/);
    assert.match(store, /setHistoryStripLayout/);
    assert.match(historyStrip, /useRef<Record<string,\s*HTMLElement \| null>>/);
    assert.match(historyStrip, /historyStripLayout/);
    assert.match(historyStrip, /history-strip--horizontal/);
    assert.match(historyStrip, /history-strip--sidebar/);
    assert.match(historyStrip, /data-layout=\{historyStripLayout\}/);
    assert.match(historyStrip, /getGalleryItemKey\(item\)/);
    assert.match(historyStrip, /scrollIntoView\(\{ block: "nearest", inline: "nearest" \}\)/);
    assert.match(historyStrip, /ref=\{\(node\) => \{/);
    assert.match(settings, /HistoryStripLayoutToggle/);
    assert.match(toggle, /history-layout-toggle/);
    assert.match(toggle, /<Segmented<HistoryStripLayout>/);
    assert.match(toggle, /\["rail", "horizontal", "sidebar"\]/);
    assert.match(en, /historyStripLayoutTitle/);
    assert.match(ko, /historyStripLayoutTitle/);
  });

  it("does not introduce backend coupling for navigation UX", () => {
    const routes = readSource("routes/history.ts");
    const test = readSource("tests/gallery-navigation-ux-contract.test.ts");

    assert.doesNotMatch(routes, /galleryNavigation/);
    assert.match(test, /does not introduce backend coupling/);
  });
});

/**
 * What App computed with its own comparisons before `screenLayoutOf` (kept here as the oracle): the layout table has to give the same flags
 * for every screen, with the settings open or closed, on a desktop and on a phone.
 */
describe("screen layout table", () => {
  const MODES: UIMode[] = ["classic", "node", "agent", "library", "asset-gen", "home", "photo-edit", "styles"];

  /** What App computed with its own comparisons before `screenLayoutOf` (kept here as the oracle) for the three flags the screens still read. */
  function oracle(uiMode: UIMode, settingsOpen: boolean, isMobile: boolean) {
    const isCreateMode = uiMode === "classic" && !settingsOpen;
    const open = (...modes: UIMode[]) => modes.includes(uiMode);
    return {
      create: isCreateMode,
      noSidebar: isCreateMode || open("home", "agent", "library", "asset-gen", "photo-edit", "styles", "node"),
      rightPanel: !isMobile && !isCreateMode && !open("agent", "library", "asset-gen", "home", "photo-edit", "styles"),
    };
  }

  it("gives the flags App used to compute for every screen, settings state and device", () => {
    for (const mode of MODES) {
      for (const settingsOpen of [false, true]) {
        for (const isMobile of [false, true]) {
          assert.deepEqual(screenLayoutOf(mode, settingsOpen, isMobile), oracle(mode, settingsOpen, isMobile), `${mode} settings=${settingsOpen} mobile=${isMobile}`);
        }
      }
    }
  });
});

describe("the settings' close button names where it goes back to", () => {
  const MODES: UIMode[] = ["classic", "node", "agent", "library", "asset-gen", "home", "photo-edit", "styles"];
  const LOCALES = ["ko", "en", "zh-Hans", "zh-Hant"] as const;

  it("has a label for every screen in every language, and no two screens share one", () => {
    for (const locale of LOCALES) {
      const labels = MODES.map((mode) => settingsBackLabel(locale, mode));
      assert.ok(labels.every((label) => label.length > 0), locale);
      assert.equal(new Set(labels).size, MODES.length, `${locale}: each screen has its own label`);
    }
  });

  it("is what the close button carries, read from the screen under the settings", () => {
    const settings = readFileSync(join(root, "ui/src/components/SettingsWorkspace.tsx"), "utf8");
    assert.match(settings, /settingsBackLabel\(locale, normalizeUIMode\(useAppStore\(\(s\) => s\.uiMode\)\)\)/);
    assert.match(settings, /className="settings-close"[\s\S]*?aria-label=\{backLabel\}[\s\S]*?title=\{backLabel\}/);
  });
});
