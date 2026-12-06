import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { touchLen } from "./_cssLength.ts";

const root = process.cwd();
const read = (path) => readFileSync(join(root, path), "utf8");

describe("Asset Gen media lightbox contract", () => {
  it("keeps preview state local and limits opening to the media button", () => {
    const workspace = read("ui/src/components/assetgen/AssetGenWorkspace.tsx");

    assert.match(workspace, /useState<GenerateItem \| null>\(null\)/);
    assert.match(workspace, /className="assetgen-tile__media"/);
    assert.match(workspace, /aria-label=\{mediaLabel\}/);
    assert.match(workspace, /onClick=\{\(\) => setPreviewItem\(item\)\}/);
    assert.match(workspace, /className="assetgen-tile__key" onClick=\{\(\) => setKeyingTarget\(item\)\}/);
    assert.match(workspace, /className="assetgen-tile__retry"[\s\S]*retrySave\(item\.requestId!\)/);
    assert.match(workspace, /previewItem \? <AssetMediaLightbox item=\{previewItem\} onClose=\{closePreview\} \/>/);
  });

  it("reuses the lightbox from the Assets library without stealing detail or delete clicks", () => {
    const workspace = read("ui/src/components/assets/AssetsWorkspace.tsx");
    const grid = read("ui/src/components/assets/AssetsGrid.tsx");
    const assetPreview = read("ui/src/lib/assetPreview.ts");

    assert.match(workspace, /useState<GenerateItem \| null>\(null\)/);
    assert.match(workspace, /const preview = useCallback\(\(asset: AssetItem\) => setPreviewItem\(assetToPreviewItem\(asset\)\), \[\]\)/);
    // The grid's tile only selects on a click and opens the viewer on a double click; the lightbox is the viewer's big picture.
    assert.match(workspace, /onOpen=\{onPreview\}/);
    assert.doesNotMatch(grid, /onPreview/);
    assert.match(read("ui/src/components/assets/AssetsViewerStage.tsx"), /onOpen=\{asset && media \? \(\) => onOpen\(asset\) : undefined\}/);
    assert.match(workspace, /previewItem \? <AssetMediaLightbox item=\{previewItem\} onClose=\{closePreview\} \/>/);
    assert.match(
      assetPreview,
      /\(derivedKind\.startsWith\("keyed-"\) \|\| derivedKind === "vector-svg"\) \? "edit" : "imported"/,
    );
    assert.match(grid, /className="assets-tile__preview" aria-label=\{previewLabel\}/);
    assert.match(grid, /useAssetTileGesture\(\{ id: item\.id, onSelect, onOpen,/);
    assert.match(read("ui/src/components/assets/useAssetTileGesture.ts"), /useTileGesture\(\(\) => onSelect\?\.\(id\), \(\) => onOpen\?\.\(id\)\)/);
    assert.match(grid, /className=\{`assets-tile__delete[\s\S]*event\.stopPropagation\(\); void remove\(\)/);
  });

  it("is the app's Modal: named by its title, closing on Escape and on the scrim, with the page locked and focus returned by the Modal", () => {
    const lightbox = read("ui/src/components/assetgen/AssetMediaLightbox.tsx");

    assert.match(lightbox, /import \{ Button, IconButton, Modal \} from "\.\.\/ui";/);
    assert.match(lightbox, /<Modal open labelledBy=\{titleId\} size="xl" purpose="info" padding=\{0\} className="assetgen-lightbox" onClose=\{close\}>/);
    assert.match(lightbox, /<h2 id=\{titleId\}>/);
    assert.match(lightbox, /<IconButton className="assetgen-lightbox__control" label=\{t\("assetGen\.closePreview"\)\} icon=\{<CloseIcon \/>\} onClick=\{close\} \/>/);
    // The dialog of its own (role, scrim button, scroll lock, focus hook) went with the move to the Modal.
    assert.doesNotMatch(lightbox, /useAgentDialogFocus|role="dialog"|aria-modal|assetgen-lightbox__backdrop|document\.body\.style\.overflow/);
  });

  it("supports fit and 2x image zoom while preserving transparent keyed media", () => {
    const lightbox = read("ui/src/components/assetgen/AssetMediaLightbox.tsx");
    const css = read("ui/src/styles/assetgen-workspace.css");

    assert.match(lightbox, /const \[zoomed, setZoomed\] = useState\(false\)/);
    assert.match(lightbox, /aria-pressed=\{zoomed\}/);
    assert.match(lightbox, /setZoomed\(\(current\) => !current\)/);
    assert.match(lightbox, /item\.kind === "edit" \? "is-keyed" : ""/);
    assert.match(css, /\.assetgen-lightbox__stage\s*\{[^}]*overflow:\s*auto;[^}]*overscroll-behavior:\s*contain;[^}]*touch-action:\s*pan-x pan-y/s);
    assert.match(css, /\.assetgen-lightbox__stage:not\(\.is-zoomed\) img, \.assetgen-lightbox__stage video\s*\{[^}]*position:\s*absolute;[^}]*width:\s*100%;[^}]*height:\s*100%/s);
    assert.match(css, /\.assetgen-lightbox__stage\.is-zoomed img\s*\{[^}]*width:\s*200%;[^}]*max-width:\s*none/s);
    assert.match(css, /\.assetgen-lightbox__stage\.is-keyed\s*\{[^}]*repeating-conic-gradient/s);
  });

  it("moves video playback into the popup with a native manual fallback", () => {
    const workspace = read("ui/src/components/assetgen/AssetGenWorkspace.tsx");
    const lightbox = read("ui/src/components/assetgen/AssetMediaLightbox.tsx");

    assert.match(workspace, /<video[\s\S]*muted[\s\S]*playsInline[\s\S]*preload="metadata"[\s\S]*aria-hidden="true"/);
    assert.doesNotMatch(workspace, /<video[\s\S]{0,240}\bcontrols\b/);
    assert.match(lightbox, /item\.mediaType === "video"/);
    assert.match(lightbox, /<video[\s\S]*controls[\s\S]*autoPlay[\s\S]*muted[\s\S]*playsInline[\s\S]*preload="metadata"/);
    assert.match(lightbox, /poster=\{item\.thumb \|\| undefined\}/);
  });

  it("keeps the viewer responsive, focused, and reduced-motion safe", () => {
    const css = read("ui/src/styles/assetgen-workspace.css");

    // The Modal draws the box, the scrim and the stacking; the stylesheet only sizes the panel inside it.
    assert.doesNotMatch(css, /\.assetgen-lightbox\s*\{[^}]*position:\s*fixed/s);
    assert.match(css, /\.assetgen-lightbox__panel\s*\{[^}]*grid-template-rows:\s*auto minmax\(0, 1fr\) auto;[^}]*height:\s*min\(760px, calc\(100dvh - 64px\)\)/s);
    assert.match(css, new RegExp(String.raw`\.assetgen-lightbox__control, \.assetgen-lightbox__zoom\s*\{[^}]*min-inline-size:\s*${touchLen()};[^}]*min-block-size:\s*${touchLen()}`, "s"));
    assert.match(css, /\.assetgen-lightbox__stage:focus-visible/);
    // The panel is as tall as the window allows on a phone too (the Modal sizes to its content, so a percentage height would collapse).
    assert.doesNotMatch(css, /@media \(max-width: 480px\)[^@]*\.assetgen-lightbox__panel\s*\{[^}]*height:\s*100%/);
    assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
    assert.match(css, /@media \(max-width: 800px\)[\s\S]*\.assetgen-tile__open-hint\s*\{\s*opacity:\s*1/);
  });

  it("carries preview names and actions in both locales", () => {
    const keys = [
      "previewImage",
      "previewVideo",
      "previewDialogTitle",
      "closePreview",
      "zoomIn",
      "zoomOut",
      "openHintImage",
      "openHintVideo",
      "imageFallback",
      "videoFallback",
    ];
    for (const localeName of ["en", "ko"]) {
      const locale = JSON.parse(read(`ui/src/i18n/${localeName}.json`));
      for (const key of keys) assert.equal(typeof locale.assetGen[key], "string", `${localeName}.${key}`);
    }
  });
});
