import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

/**
 * The InfoTip panel opens inside dialogs and sheets as well as on the page, so it has to sit above every other layer. It used to be a panel the
 * app put in <body> with its own z-index token, which a test kept above every other z-index. Now the (i) button is the astryx InfoTip, and its panel
 * is astryx's own layer: the top layer, which no z-index can pass and which is stacked and dismissed with the dialogs, menus and toasts. The
 * guarantee ("an open tip is never covered by the dialog that holds its button") is kept by there being no second mechanism: no portal of the
 * app's own, no layer token, and a controls/InfoTip that only delegates. The browser check (a tip opens above a dialog) is in the e2e specs.
 */

const root = join(import.meta.dirname, "..", "ui", "src");
const read = (...parts: string[]) => readFileSync(join(root, ...parts), "utf8");

test("controls/InfoTip delegates to the ui InfoTip and puts nothing in <body> itself", () => {
  const source = read("components", "controls", "InfoTip.tsx");
  assert.ok(!/createPortal|react-dom/.test(source), "no portal: the panel is the astryx layer's");
  assert.match(source, /import \{ InfoTip as UiInfoTip \} from "\.\.\/ui";/);
  assert.match(source, /<UiInfoTip\b/);
  assert.ok(!/position:\s*fixed|\.style\.(left|top)/.test(source), "and it places nothing by hand");
});

test("the ui InfoTip is the astryx InfoTip, whose tooltip is built on the layer stack", () => {
  const source = read("components", "ui", "overlay", "InfoTip.tsx");
  assert.match(source, /from "@astryxdesign\/core\/InfoTip"/);
  assert.ok(!/createPortal/.test(source));
});

test("no stylesheet gives an InfoTip a layer of its own", () => {
  const css = read("styles", "info-tip.css");
  assert.ok(!/z-index|--z-infotip/.test(css), "a z-index cannot pass the top layer and would only mislead");
  const sheets = [join(root, "index.css"), ...readdirSync(join(root, "styles")).filter((name) => name.endsWith(".css")).map((name) => join(root, "styles", name))];
  for (const file of sheets) assert.ok(!/--z-infotip/.test(readFileSync(file, "utf8")), `${file} still names the retired layer token`);
});
