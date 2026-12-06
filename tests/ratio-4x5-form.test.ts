import assert from "node:assert/strict";
import { before, test } from "node:test";
import { loadUiModule } from "./_renderUi.ts";
import { withJobTrackingUi } from "./_jobTrackingUiFixture.ts";
import { sizeForAspect } from "../ui/src/lib/presetFeedModel.ts";
import { summarySize } from "../ui/src/lib/generationSummary.ts";
import { gptImageSizeProblem } from "../lib/gptImageSize.ts";
import { SUPPORTED_MINIMAX_RATIOS } from "../lib/minimaxRatios.ts";

/**
 * 4:5 in the create form: 1024x1280 is one of the listed sizes, a 4:5 preset selects that entry instead of a custom size, the
 * stored form restores it, and the summary line reads "4:5". The picker's list and the list the stored form restores are held
 * together. A lane that reads a pixel size as one of its own ratios (MiniMax, which has no 4:5) neither lists the entry nor sends it.
 */

interface SizeRow { readonly value: string; readonly label: string; readonly sub: string }
interface Lists {
  SIZE_PRESETS_ROW1: readonly SizeRow[]; SIZE_PRESETS_ROW2: readonly SizeRow[];
  SIZE_PRESETS_ROW3: readonly SizeRow[]; SIZE_PRESETS_ROW4: readonly SizeRow[];
  SIZE_PRESET_VALUES: ReadonlySet<string>;
  listedSizesFor(ratios: readonly string[] | null): readonly SizeRow[];
  listedSizeFor(size: string, ratios: readonly string[] | null): string;
  /** The create form's size select as markup, for the store fields given. */
  renderPicker(state: Record<string, unknown>): string;
}

let listed: readonly SizeRow[];
let stored: ReadonlySet<string>;
let lists: Lists;
before(async () => {
  lists = await loadUiModule<Lists>(`
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { useAppStore } from "./ui/src/store/useAppStore";
    import { SizePicker } from "./ui/src/components/SizePicker";
    export { SIZE_PRESETS_ROW1, SIZE_PRESETS_ROW2, SIZE_PRESETS_ROW3, SIZE_PRESETS_ROW4, listedSizesFor, listedSizeFor } from "./ui/src/lib/size";
    export { SIZE_PRESET_VALUES } from "./ui/src/store/storePersistence";
    export function renderPicker(state) {
      Object.assign(useAppStore.getState(), { customW: 1024, customH: 1024, setSizePreset() {}, setCustomSize() {} }, state);
      return renderToStaticMarkup(createElement(SizePicker));
    }`);
  listed = [...lists.SIZE_PRESETS_ROW1, ...lists.SIZE_PRESETS_ROW2, ...lists.SIZE_PRESETS_ROW3, ...lists.SIZE_PRESETS_ROW4];
  stored = lists.SIZE_PRESET_VALUES;
});

test("the size picker lists 1024x1280 as 4:5, next to 3:4, and the GPT lane takes it", () => {
  const values = listed.map((row) => row.value);
  const row = listed.find((entry) => entry.value === "1024x1280");
  assert.deepEqual([row?.label, row?.sub], ["1024×1280", "4:5"]);
  assert.equal(values.indexOf("1024x1280"), values.indexOf("1024x1360") + 1, "the portrait ratios sit together");
  assert.equal(new Set(values).size, values.length, "no size is listed twice");
  assert.equal(gptImageSizeProblem("1024x1280"), null);
});

test("every listed size is one the stored form restores, and a preset of a listed ratio asks for that very entry", () => {
  for (const row of listed) {
    assert.ok(stored.has(row.value), `${row.value} is restored as a listed size`);
    // The 2K and 4K entries share a ratio with a 1K entry; a preset asks for the 1K one.
    if (/^\d+:\d+$/.test(row.sub)) assert.equal(sizeForAspect(row.sub), row.value, `a ${row.sub} preset selects ${row.value}`);
  }
  for (const value of stored) {
    if (value !== "auto" && value !== "custom") assert.ok(listed.some((row) => row.value === value), `${value} is offered by the picker`);
  }
});

test("the summary line names the new size by its ratio", () => {
  assert.equal(summarySize("1024x1280"), "4:5 · 1024×1280");
});

test("a 4:5 preset's size lands on the listed entry, is what the form sends, and comes back after a reload", () => withJobTrackingUi(async (f) => {
  const store = f.runtime.useAppStore;
  store.getState().setProvider("oauth");
  store.getState().setSizePreset("custom");
  const size = sizeForAspect("4:5");
  assert.equal(size, "1024x1280");
  assert.deepEqual(f.runtime.parseMetadataSize(size), { preset: "1024x1280" });
  assert.deepEqual(f.runtime.applyFormBindings({ size }, new Set(["size"])), [], "the form takes the size");
  assert.equal(store.getState().sizePreset, "1024x1280", "the listed entry is selected, not a custom size");
  assert.equal(store.getState().getResolvedSize(), "1024x1280");
  assert.equal(f.runtime.loadGenerationDefaults().sizePreset, "1024x1280");
  assert.equal(f.requests.length, 0, "choosing a size sends nothing");
}));

const MINIMAX = { provider: "minimax", imageModel: "image-01" };
const offeredValues = (markup: string) => [...markup.matchAll(/<option value="(\d+x\d+)"/g)].map((match) => match[1]);
const selectedValue = (markup: string) => /<option value="([^"]*)"[^>]*\sselected/.exec(markup)?.[1];

test("a lane with its own ratio list leaves out the listed size whose ratio it does not take, and only that one", () => {
  const offered = lists.listedSizesFor(SUPPORTED_MINIMAX_RATIOS).map((row) => row.value);
  assert.deepEqual(offered, listed.map((row) => row.value).filter((value) => value !== "1024x1280"));
  assert.deepEqual(lists.listedSizesFor(null), listed, "a lane with no ratio list offers every size");
  assert.equal(lists.listedSizeFor("1024x1280", SUPPORTED_MINIMAX_RATIOS), "1024x1360", "the closest shape it offers, at the same tier");
  assert.equal(lists.listedSizeFor("1024x1280", null), "1024x1280");
  assert.equal(lists.listedSizeFor("2048x2048", SUPPORTED_MINIMAX_RATIOS), "2048x2048", "an offered size is kept");
  for (const other of ["auto", "1280x1024", "kie:4:5:1K"]) assert.equal(lists.listedSizeFor(other, SUPPORTED_MINIMAX_RATIOS), other, "not a listed size");
});

test("the create form's size select has no 4:5 entry on MiniMax and shows a 4:5 left from another lane as 3:4", () => {
  const gpt = lists.renderPicker({ provider: "oauth", imageModel: "gpt-6.1-sol", sizePreset: "1024x1280" });
  assert.ok(offeredValues(gpt).includes("1024x1280"));
  assert.equal(selectedValue(gpt), "1024x1280");
  const minimax = lists.renderPicker({ ...MINIMAX, sizePreset: "1024x1280" });
  assert.deepEqual(offeredValues(minimax), listed.map((row) => row.value).filter((value) => value !== "1024x1280"));
  assert.equal(selectedValue(minimax), "1024x1360");
  assert.equal(selectedValue(lists.renderPicker({ ...MINIMAX, sizePreset: "1824x1024" })), "1824x1024");
});

test("MiniMax is sent the size the picker shows, and the 4:5 pick is back on a lane that takes it", () => withJobTrackingUi(async (f) => {
  const store = f.runtime.useAppStore;
  store.getState().setProvider("oauth");
  store.getState().setSizePreset("1024x1280");
  store.getState().setProvider("minimax");
  assert.equal(store.getState().provider, "minimax");
  assert.equal(store.getState().getResolvedSize(), "1024x1360", "not a size the server would turn into another ratio than the one named");
  assert.equal(summarySize(store.getState().getResolvedSize()).endsWith("1024×1360"), true);
  store.getState().setSizePreset("custom");
  store.getState().setCustomSize(1024, 1280);
  assert.equal(store.getState().getResolvedSize(), "1024x1280", "a custom size goes as typed");
  store.getState().setSizePreset("1024x1280");
  store.getState().setProvider("oauth");
  assert.equal(store.getState().getResolvedSize(), "1024x1280");
  assert.equal(f.requests.length, 0);
}));
