import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

/**
 * F11 of the astryx overhaul: every file that draws the actions of a result gets their words from one place, `useResultActions` (the dictionary,
 * `lib/resultActions/catalog.ts`), and no file reaches the old chaining registry (`lib/resultChaining`, gone). A surface may choose which actions it
 * shows and what it does when one is pressed; it may not spell an action's name, so a new action or a new word is one change in one place.
 */
const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

function sources(directory: string): string[] {
  return readdirSync(new URL(`../${directory}`, import.meta.url)).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(new URL(`../${path}`, import.meta.url)).isDirectory()) return sources(path);
    return /\.(?:ts|tsx)$/.test(name) ? [path] : [];
  });
}

/** The files that draw result actions: the create screen's row, the result folder, the gallery tile, the library's info panel, a sequence cell, the styles and the agent rows. */
const DRAWING = [
  "ui/src/components/ResultActions.tsx",
  "ui/src/components/GalleryImageTile.tsx",
  "ui/src/components/library/ResultsInfo.tsx",
  "ui/src/components/library/SelectBar.tsx",
  "ui/src/components/result/SequenceCellActions.tsx",
  "ui/src/components/styles/StylesResultActions.tsx",
  "ui/src/components/agent/AgentResultActions.tsx",
  ...sources("ui/src/components/result"),
];

/** The ones among them that read the dictionary themselves; the rest are drawn by those (`ResultActionRow`, the menus) from what they are given. */
const READING = [
  "ui/src/components/ResultActions.tsx",
  "ui/src/components/library/SelectBar.tsx",
  "ui/src/components/result/SequenceCellActions.tsx",
  "ui/src/components/result/ResultModalActions.tsx",
  "ui/src/components/styles/StylesResultActions.tsx",
  "ui/src/components/agent/AgentResultActions.tsx",
];

describe("the words of a result's actions come from the dictionary only", () => {
  it("has no old chaining registry: the module is gone and nothing that draws a result action imports it", () => {
    assert.equal(existsSync(new URL("../ui/src/lib/resultChaining.ts", import.meta.url)), false);
    for (const file of DRAWING) assert.doesNotMatch(read(file), /resultChaining/, file);
  });

  it("never spells a dictionary key or an old chaining key", () => {
    for (const file of DRAWING) {
      const source = read(file);
      assert.doesNotMatch(source, /["'`]result\.action\./, `${file} names an action by its key`);
      assert.doesNotMatch(source, /["'`]result\.unavailable\./, `${file} words a reason itself`);
      assert.doesNotMatch(source, /["'`]chain\.(?:editAgain|restoreSettings|addReference|openInWorkflow|rebake|edit|animate)["'`]/, `${file} uses an old chaining name`);
    }
  });

  it("reads the actions through useResultActions", () => {
    for (const file of READING) assert.match(read(file), /useResultActions\(/, `${file} reads the dictionary`);
  });

  it("is the only reader of a definition's label key and an unavailable reason's key", () => {
    const readers = sources("ui/src").filter((file) => /\b(?:def\.labelKey|availability\.reasonKey)\b/.test(read(file)));
    assert.deepEqual(readers, ["ui/src/hooks/useResultActions.ts"]);
  });
});
