import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { feedPhotoStyle, resolveFeedStyle, promptForPhotos, styleRatioOfSize, styleSizeForRatio } from "../ui/src/lib/photoStyles.ts";
import { photosToSend } from "../ui/src/lib/photoReferences.ts";
import { touchLen } from "./_cssLength.ts";

const UI = join(import.meta.dirname, "..", "ui", "src");
const read = (path: string) => readFileSync(join(UI, path), "utf8");
const LOCALES = ["ko", "en", "zh-Hans", "zh-Hant"] as const;

function lookup(dict: unknown, key: string): unknown {
  return key.split(".").reduce<unknown>((node, part) => (node && typeof node === "object" ? (node as Record<string, unknown>)[part] : undefined), dict);
}

describe("styles screen", () => {
  it("is a screen of its own with a hash, a rail item and the first phone tab", () => {
    assert.match(read("types.ts"), /export type UIMode = [^;]*"styles"/);
    assert.match(read("lib/navigate.ts"), /styles: "#styles"/);
    assert.match(read("lib/uiMode.ts"), /case "styles":/);
    assert.match(read("components/shell/railItems.tsx"), /\{ id: "styles", mode: "styles", icon: IconStyles, labelKey: "nav\.styles", enabled: true, section: "create" \}/);
    assert.match(read("hooks/usePhoneNav.ts"), /PHONE_PRIMARY: readonly UIMode\[\] = \["styles", "classic", "photo-edit", "library"\]/);
  });

  it("opens a first run on a phone on the styles screen and keeps a stored screen", () => {
    const persistence = read("store/storePersistence.ts");
    assert.match(persistence, /if \(raw === "styles"\) return raw;/);
    assert.match(persistence, /return isPhoneViewport\(\) \? "styles" : "home";/);
  });

  it("keeps a visible Threads pick, falls back only to another visible Threads look, and allows no style", () => {
    const styles = [
      feedPhotoStyle({ id: "a", title: "A", family: "family-a", cover: "/a.webp", prompt: "look a", aspect: "1:1" }),
      feedPhotoStyle({ id: "b", title: "B", family: "family-b", cover: "/b.webp", prompt: "look b", aspect: "4:5" }),
    ];
    assert.equal(resolveFeedStyle(styles, "feed:b")?.id, "feed:b");
    assert.equal(resolveFeedStyle(styles, "profile")?.id, "feed:a");
    assert.equal(resolveFeedStyle(styles, null)?.id, "feed:a");
    assert.equal(resolveFeedStyle([], "profile"), null);
    assert.equal(styles[0]!.family, "family-a");
  });

  it("turns a preset feed look into a photo restyle with the same identity clause and its own family", () => {
    const look = feedPhotoStyle({ id: "2026-10-22-lunch", title: "해변", family: "coastal vacation portrait", cover: "/api/presets/feed/thumb/a.webp", prompt: " golden hour beach ", aspect: "1:1" });
    assert.equal(look.id, "feed:2026-10-22-lunch");
    assert.equal(look.family, "coastal vacation portrait");
    assert.equal(look.size, "1024x1024");
    assert.match(look.prompt, /^Use the attached photo as the identity reference\.[\s\S]+ Restyle the photo into this look: golden hour beach$/);
    assert.equal(feedPhotoStyle({ ...look, id: "x", aspect: null }).size, "1024x1536", "no ratio defaults to portrait");
  });

  it("maps a picked ratio into pixel and ratio-tier sizes without losing the rest of the size", () => {
    assert.equal(styleRatioOfSize("1024x1536"), "2:3");
    assert.equal(styleSizeForRatio("3:2", "1024x1536"), "1536x1024");
    assert.equal(styleSizeForRatio("16:9", "1024x1536"), "1824x1024");
    assert.equal(styleSizeForRatio("3:2", "grok:9:16:2k"), "grok:3:2:2k");
    assert.equal(styleSizeForRatio("2:3", "fal:16:9:1K"), "fal:2:3:1K");
    assert.equal(styleSizeForRatio("1:1", "kie:16:9:1K:transparent"), "kie:1:1:1K:transparent");
  });

  it("sends the picked photo first and the marked photos of the same person after it, never more than the model takes (A6)", () => {
    const [a, b, c, d] = ["a", "b", "c", "d"].map((id) => ({ id }));
    assert.deepEqual(photosToSend(a!, [], 5).map((p) => p.id), ["a"]);
    assert.deepEqual(photosToSend(b!, [a!, b!, c!], 5).map((p) => p.id), ["b", "a", "c"], "the picked one is not sent twice");
    assert.deepEqual(photosToSend(a!, [b!, c!, d!], 2).map((p) => p.id), ["a", "b"], "cut to the reference limit");
    assert.deepEqual(photosToSend(a!, [b!], 0).map((p) => p.id), ["a"], "a lane without references is refused before sending; the cut keeps one");
    const look = feedPhotoStyle({ id: "look", title: "Look", family: "family", cover: "/look.webp", prompt: "a look", aspect: "1:1" });
    assert.equal(promptForPhotos(look, 1), look.prompt, "one photo: the prompt as it was");
    assert.match(promptForPhotos(look, 3), /All attached photos show the same person; use them together as the identity reference\./);
    assert.doesNotMatch(promptForPhotos(look, 3), /Use the attached photo as the identity reference\./);
  });

  it("stores my photos as tagged image assets, never as elements", () => {
    const source = read("lib/myPhotos.ts");
    assert.match(source, /export const MY_PHOTO_TAG = "my-photo";/);
    assert.match(source, /createAsset\(\{ kind: "image", filePath: item\.filename,[^}]*tags: \[MY_PHOTO_TAG\] \}\)/);
    assert.doesNotMatch(source, /"element"|promoteToElement/);
  });

  it("sends one compressed photo as the reference with MPW bypassed, on the lane already chosen, and keeps running off-screen", () => {
    const source = read("components/styles/styleRunStore.ts");
    assert.match(source, /n: 1,\s*mode: "direct",\s*references,/);
    assert.match(source, /imageRequestOptions\(s\.provider, coreImageRequestModel\(s\)/);
    assert.match(source, /const limit = styleReferenceLimit\(s\)/, "the reference limit comes from the same snapshot as the request");
    assert.match(source, /photosToSend\(photo, options\.companions, limit\)/);
    assert.match(source, /export const useStyleRun = create</);
    assert.match(read("lib/myPhotos.ts"), /await compressToBase64\(/);
    // The result joins the history without taking over the create screen's current picture.
    assert.match(source, /addGeneratedHistoryItem\(item, \{ select: false \}\)/);
    assert.match(read("store/storeGraphSave.ts"), /options\.select !== false &&/);
  });

  it("refuses a lane that cannot take a photo and reports a cancel the server had already taken", () => {
    const source = read("components/styles/styleRunStore.ts");
    assert.match(source, /PROVIDER_SURFACE_SUPPORT\[provider\]\.generate\.references/);
    assert.match(source, /isCanceledInDoubt\(error\)\) \{ setRun\(\{ kind: "failed", reason: "canceledInDoubt" \}\)/);
    assert.match(source, /handleError\(error, useAppStore\.getState\(\), lane\)/);
  });

  it("lays a computer screen out as a large picture beside a fixed panel whose rows wrap into grids", () => {
    const css = read("styles/styles-studio.css");
    const desktop = css.slice(css.indexOf("@media (min-width: 801px)"));
    assert.match(desktop, /\.styles-studio \{ grid-template-columns: minmax\(0, 1fr\) clamp\(320px, 30vw, 400px\);/);
    assert.match(desktop, /\.styles-studio__photos \{ flex-wrap: wrap;/);
    assert.match(desktop, /\.styles-studio__styles \{ display: grid; grid-template-columns: repeat\(auto-fill, minmax\(72px, 1fr\)\);/);
    assert.match(desktop, /\.styles-studio__footer \{ position: sticky; inset-block-end: 0;/);
  });

  it("says under the button which lane and model a run uses and who pays, and opens the app's own select in place to change it (A7)", () => {
    const line = read("components/styles/StylesModelLine.tsx");
    assert.match(line, /useSelectorState\(/);
    assert.match(line, /chipsText\(t, selectedChipsOf\(rows\)\)/);
    assert.match(line, /\{open \? <div id="styles-model-select"[^>]*><GenProviderModelSelect/);
    assert.match(read("components/styles/StylesWorkspace.tsx"), /<StylesModelLine \/>/);
    for (const locale of LOCALES) {
      const dict: unknown = JSON.parse(read(`i18n/${locale}.json`));
      for (const key of ["styles.madeWith", "styles.modelChange", "styles.modelDone"]) assert.equal(typeof lookup(dict, key), "string", `${locale} ${key}`);
    }
  });

  it("keeps its small controls reachable by touch", () => {
    const css = read("styles/styles-studio.css");
    assert.match(css, new RegExp(String.raw`\.styles-studio__tool::after \{[^}]*width: ${touchLen()}; height: ${touchLen()};`));
    assert.match(css, new RegExp(String.raw`@media \(max-width: 800px\) \{[\s\S]*\.styles-studio__primary \{ min-height: ${touchLen()}; \}`), "the one main button is a 44px target on a phone (astryx draws it, 36px at rest)");
    assert.match(css, new RegExp(String.raw`\.styles-studio__compare-choice \{ min-height: ${touchLen()}; \}`));
    assert.match(css, new RegExp(String.raw`@media \(max-width: 800px\) \{[\s\S]*\.styles-studio__text-btn, \.styles-studio__family, \.styles-studio__footer \.ctl-select__trigger \{ min-width: ${touchLen()}; min-height: ${touchLen()}; \}`));
  });
});
