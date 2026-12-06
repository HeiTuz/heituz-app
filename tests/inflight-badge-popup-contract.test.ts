import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

function read(path) {
  return readFileSync(path, "utf8");
}

test("the node-mode compact list belongs to the canvas jobs panel", () => {
  // The old desktop sidebar that swapped this list for the badge popup is gone (it was never visible); the badge component stays.
  assert.equal(
    read("ui/src/components/node-canvas/NodeStudioSidebarPanels.tsx").match(/<InFlightList \/>/g)?.length,
    1,
    "the node-mode compact list belongs to the canvas jobs panel",
  );
});

test("badge hides at zero and exposes hover, pin, and disclosure semantics", () => {
  const badge = read("ui/src/components/composer/InFlightBadge.tsx");

  assert.match(badge, /useAppStore\(\(s\) => s\.inFlight\.length\)/);
  assert.match(badge, /count === 0/);
  assert.match(badge, /aria-live="polite"/);
  assert.match(badge, /aria-expanded=\{open\}/);
  assert.match(badge, /aria-controls=\{panelId\}/);
  assert.match(badge, /aria-haspopup=\{variant === "popup" \? "dialog" : undefined\}/);
  assert.match(badge, /HOVER_OPEN_DELAY_MS/);
  assert.match(badge, /CLOSE_DELAY_MS/);
  assert.match(badge, /setMode\("pinned"\)/);
  assert.match(badge, /onToggle\?\.\(nextOpen\)/);
  assert.match(badge, /variant === "inline"/);
});

test("popup is an astryx Popover in the top layer, anchored to the badge, and keeps the list and its dialog name", () => {
  const popup = read("ui/src/components/composer/InFlightPopup.tsx");
  const css = read("ui/src/styles/inflight-tray.css");
  const progressCss = read("ui/src/styles/progress-composer.css");

  assert.doesNotMatch(popup, /createPortal|document\.body/, "nothing is portalled to the body: the top layer is the Popover's");
  assert.match(popup, /import \{ Popover \} from "\.\.\/ui"/);
  assert.match(popup, /<Popover[\s\S]*?anchorRef=\{anchorRef as RefObject<HTMLElement>\}/);
  assert.match(popup, /isModal=\{false\}/, "the badge's popup is not modal");
  assert.match(popup, /label=\{t\("inflight\.title"\)\}/);
  assert.doesNotMatch(popup, /event\.key !== "Escape"|addEventListener/, "Escape and the press outside are astryx's");
  assert.doesNotMatch(popup, /ResizeObserver|getBoundingClientRect|closest\("\.sidebar"\)/, "astryx places the popup");
  assert.match(popup, /<InFlightList variant="popup" panelId=\{panelId\} \/>/);
  assert.doesNotMatch(css, /\.inflight-popup\s*\{[^}]*position:\s*fixed/);
  assert.match(css, /@media \(max-width:\s*800px\)[\s\S]*?\.inflight-popup/);
  assert.match(progressCss, /@import "\.\/inflight-tray\.css"/);
});

test("rich list owns panel ids and only one video job gets determinate progress", () => {
  const list = read("ui/src/components/InFlightList.tsx");

  assert.match(list, /variant:\s*"popup" \| "inline"; panelId: string/);
  assert.match(list, /panelId: string/);
  assert.match(list, /id=\{props\.panelId\}/);
  assert.match(list, /const videoJobs = props\.jobs\.filter/);
  assert.match(list, /videoJobs\.length === 1/);
  assert.match(list, /role="progressbar"/);
  assert.match(list, /aria-valuenow=\{progressPercent \?\? undefined\}/);
  assert.match(list, /className="in-flight-cancel"/);
  assert.match(list, /cancelInFlightJob\(f\.id\)/);
  assert.match(list, /in-flight-placeholder/);
});

test("AssetGen keeps the default compact InFlightList render contract", () => {
  const assetGen = read("ui/src/components/assetgen/AssetGenWorkspace.tsx");
  const list = read("ui/src/components/InFlightList.tsx");

  assert.match(assetGen, /<InFlightList \/>/);
  assert.doesNotMatch(assetGen, /<InFlightList\s+variant=/);
  assert.match(list, /if \(!\("panelId" in props\)\)/);
  assert.match(list, /className="in-flight-list"/);
  assert.match(list, /\{truncate\(f\.prompt\)\}/);
});

test("popup copy is localized with English and Korean parity", () => {
  const en = JSON.parse(read("ui/src/i18n/en.json"));
  const ko = JSON.parse(read("ui/src/i18n/ko.json"));

  for (const locale of [en, ko]) {
    assert.equal(typeof locale.inflight.title, "string");
    assert.equal(typeof locale.inflight.badgeOpen, "string");
    assert.equal(typeof locale.inflight.badgeClose, "string");
    assert.equal(typeof locale.inflight.footerHint, "string");
    assert.equal(typeof locale.inflight.kindImage, "string");
    assert.equal(typeof locale.inflight.kindVideo, "string");
    assert.equal(typeof locale.inflight.kindNode, "string");
  }
  assert.equal(en.inflight.footerHint, "You can close this panel — generations will continue.");
});
