import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { toPx } from "./_cssLength.ts";

/**
 * Source-level promises of the result actions (P5b S10) that no render shows: the drag payload has one name, restoring never
 * submits, the form banner keeps off the bars, and the new words keep to the product's vocabulary.
 */
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const json = (path: string) => JSON.parse(read(path)) as Record<string, unknown>;

function sources(dir: string): string[] {
  return readdirSync(new URL(`../${dir}`, import.meta.url)).flatMap((name) => {
    const path = join(dir, name);
    return statSync(new URL(`../${path}`, import.meta.url)).isDirectory() ? sources(path) : /\.(tsx?|css)$/.test(name) ? [path] : [];
  });
}

describe("the drag payload of a result", () => {
  const files = sources("ui/src");
  it("has one name, application/imggen2-ref, with no alias for the old one", () => {
    const old = ["application", ["ima", "2-ref"].join("")].join("/");
    assert.deepEqual(files.filter((file) => read(file).includes(old)), []);
    const producers = ["ui/src/components/HistoryStrip.tsx", "ui/src/components/Canvas.tsx", "ui/src/components/GalleryImageTile.tsx"];
    for (const file of producers) assert.match(read(file), /application\/imggen2-ref/, file);
    for (const file of ["ui/src/components/PromptComposer.tsx", "ui/src/components/ImageNode.tsx"]) assert.match(read(file), /getData\("application\/imggen2-ref"\)/, file);
  });
});

describe("starting from a result", () => {
  it("sends a drag through the same road as the button, and asks before \"continue here\" replaces a draft", () => {
    assert.match(read("ui/src/components/composer/attachDroppedResult.ts"), /addResultReference\(/);
    assert.match(read("ui/src/components/PromptComposer.tsx"), /attachDroppedResult\(item, caret, insertAttachmentTags\)/);
    // "Vary" (run.ts), the canvas details' own vary (canvasVary.ts) and "continue as URL" (an extra item of the menu) each ask before they replace the draft.
    for (const [file, call, scope] of [
      ["ui/src/lib/resultActions/run.ts", "continueFromItem(item)", "async function vary"],
      ["ui/src/components/result/canvasVary.ts", "continueFromItem(item)", "export const varyOnCanvas"],
      ["ui/src/components/result/useResultExtras.tsx", "continueFromItemAsUrl(item)", "async function continueAsUrl"],
    ] as const) {
      const source = read(file);
      const asked = source.lastIndexOf("confirmReplaceDraft(item)", source.indexOf(call));
      assert.ok(asked > source.lastIndexOf(scope, source.indexOf(call)) && asked > -1, `${file}: ${call} is preceded by the question`);
    }
  });
  it("puts the cursor in the prompt through a request the field answers, not by looking for the field in the page", () => {
    for (const file of ["ui/src/store/settingsRestore.ts", "ui/src/lib/resultActions/run.ts", "ui/src/components/result/canvasVary.ts"]) {
      assert.match(read(file), /requestPromptFocus\(\)/, file);
      assert.doesNotMatch(read(file), /querySelector/, file);
    }
    assert.match(read("ui/src/components/PromptComposer.tsx"), /usePromptFocus\(textareaRef\)/);
  });
});

describe("restoring settings", () => {
  const FILES = ["ui/src/store/settingsRestore.ts", "ui/src/lib/restoreModel.ts", "ui/src/lib/restoreSource.ts", "ui/src/components/restore/SettingsRestoreDialog.tsx"];
  it("reads the ledger and the library and changes the form, but never plans, submits, refines a prompt or reserves a credit", () => {
    for (const file of FILES) {
      assert.doesNotMatch(read(file), /submitTemplateRun|planTemplateRun|submitFormRunImpl|runGenerate|prepareMpw|postGenerate|\/api\/generate|\/api\/runs"|\/mpw\//, file);
    }
  });
  it("keeps the unrestorable parts out of the form: every part is checked against the form's own test before it is applied", () => {
    const apply = read("ui/src/store/applyFormBindings.ts");
    assert.match(apply, /export function formValueIsApplicable/);
    assert.match(read("ui/src/store/settingsRestore.ts"), /isApplicable: formValueIsApplicable/);
  });
  it("is reached from the result viewer, the gallery tile, the details dialog, and nowhere else submits", () => {
    assert.match(read("ui/src/lib/resultActions/run.ts"), /case "restore": return restore\(item\)/);
    assert.match(read("ui/src/lib/resultActions/run.ts"), /await openSettingsRestore\(item\)/);
    assert.match(read("ui/src/components/result/ResultModalActions.tsx"), /useResultActions\(item, "libraryInfo"\)/);
    assert.match(read("ui/src/App.tsx"), /<SettingsRestoreDialog \/>/);
  });
});

describe("the form banner on the workflow canvas", () => {
  const css = read("ui/src/styles/node-canvas-extras.css");
  it("sits below the batch bar on a wide canvas (clear of the 64px row) and at the foot on a narrow one (clear of the toolbar)", () => {
    assert.match(read("ui/src/components/node-canvas/FormGraphBanner.tsx"), /<Panel position="top-right" className="form-graph-banner">/);
    assert.match(css, /\.react-flow__panel\.form-graph-banner \{ margin-top: 128px;/);
    const narrow = /@media \(max-width: 680px\) \{\s*\.react-flow__panel\.form-graph-banner\.top\.right \{([^}]*)\}/.exec(css)?.[1] ?? "";
    assert.match(narrow, /top: auto/);
    assert.match(narrow, /bottom: 14px/);
    assert.match(narrow, /width: calc\(100% - 96px\)/, "clear of the controls at the left edge");
  });
  it("lifts the status line over the banner at the foot instead of printing through it (measured 390px: banner 760-830, status 726-744)", () => {
    const narrow = /@media \(max-width: 680px\) \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? "";
    assert.match(narrow, /\.node-canvas:has\(\.form-graph-banner\) \.node-studio-status \{ bottom: 100px; \}/);
  });
  it("keeps off the element tray that the batch bar pushes down", () => {
    const index = read("ui/src/index.css");
    assert.match(index, /\.node-canvas:has\(\.node-batch-bar\) \.node-studio-element-panel \{ margin-top: 128px !important; \}/);
    // The tray is 230px wide at 15px; the banner leaves that column free.
    assert.match(css, /max-width: min\(560px, calc\(100% - 290px\)\)/);
  });
});

describe("the parent chip on a gallery tile", () => {
  // The pattern captures a CSS length; it is read as its size in px at the given root font size.
  const px = (css: string, pattern: RegExp, root: number): number => toPx(pattern.exec(css)?.[1] ?? "", { root }) ?? Number.NaN;
  const star = read("ui/src/styles/favorite-star.css");
  const restore = read("ui/src/styles/result-restore.css");
  for (const root of [12, 16, 20, 32]) {
    it(`sits below the favorite star at a ${root}px root, so a press on it opens the source and never toggles the favorite`, () => {
      const starTop = px(star, /\.favorite-star--gallery \{\s*top: ([^;]+);/, root);
      const starSize = px(star, /\.favorite-star\.favorite-star \{[^}]*?height: ([^;]+);/, root);
      const slotTop = px(restore, /\.gallery__parent-slot \{[^}]*?top: ([^;]+);/, root);
      assert.ok(slotTop >= starTop + starSize, `slot top ${slotTop} must clear the star's bottom ${starTop + starSize}`);
      // On touch the star is meant to be 44px or more: the slot follows it.
      const touchStar = px(star, /@media \(hover: none\), \(pointer: coarse\) \{\s*\.favorite-star \{\s*width: [^;]+;\s*height: ([^;]+);/, root);
      const touchSlot = px(restore, /@media \(hover: none\), \(pointer: coarse\) \{\s*\.gallery__parent-slot \{\s*top: ([^;]+);/, root);
      assert.ok(touchSlot >= starTop + touchStar, `touch slot top ${touchSlot} must clear ${starTop + touchStar}`);
    });
  }
});

describe("the result actions are the dictionary's on every surface that draws a result", () => {
  const SURFACES = [
    "ui/src/components/ResultActions.tsx", "ui/src/components/result/SequenceCellActions.tsx", "ui/src/components/result/ResultChainOverlay.tsx",
    "ui/src/components/result/ResultActionRow.tsx", "ui/src/components/library/SelectBar.tsx", "ui/src/components/GalleryImageTile.tsx", "ui/src/components/library/ResultsInfo.tsx",
  ];
  it("takes the name of an action from `useResultActions` and never spells a dictionary key or an old chaining key itself", () => {
    for (const file of SURFACES) {
      const source = read(file);
      assert.doesNotMatch(source, /["'`]result\.action\./, `${file} names an action by its key`);
      assert.doesNotMatch(source, /["'`]chain\.(?:editAgain|restoreSettings|addReference|openInWorkflow|rebake|edit|animate)["'`]/, `${file} uses an old chaining name`);
    }
    for (const file of ["ui/src/components/ResultActions.tsx", "ui/src/components/result/SequenceCellActions.tsx", "ui/src/components/result/ResultChainOverlay.tsx", "ui/src/components/library/SelectBar.tsx"]) {
      assert.match(read(file), /useResultActions\(/, `${file} reads the dictionary`);
    }
  });
  it("has no lib/resultChaining module left, and nothing under the result and library screens names it (the old registry the dictionary replaced)", () => {
    assert.equal(existsSync(new URL("../ui/src/lib/resultChaining.ts", import.meta.url)), false);
    const owned = [...sources("ui/src/components/result"), ...sources("ui/src/components/library"), ...sources("ui/src/components/gallery"), "ui/src/components/ResultActions.tsx", "ui/src/components/GalleryImageTile.tsx"];
    assert.deepEqual(owned.filter((file) => /resultChaining/.test(read(file))), []);
  });
  it("puts the main actions first (vary, edit), save beside them, and everything else in the one menu, on the create result, the details and a sequence cell alike", () => {
    const catalog = read("ui/src/lib/resultActions/catalog.ts");
    assert.match(catalog, /const FULL: SurfaceLayout = \{ primary: \["vary", "edit"\], secondary: \["save"\], more: FULL_MORE \}/);
    const row = read("ui/src/components/result/ResultActionRow.tsx");
    assert.ok(row.indexOf("groups.primary.map") < row.indexOf("groups.secondary.map") && row.indexOf("groups.secondary.map") < row.indexOf("<MoreMenu"));
  });
});

describe("the vocabulary of the new words", () => {
  const LOCALES = ["ko", "en", "zh-Hans", "zh-Hant"];
  const ROOTS: Array<[string, readonly string[]]> = [["restore", []], ["editAgain", []], ["hold", ["reattach"]], ["chain", []]];
  const BANNED = /무료|구독|앱 크레딧|free|subscription|app credits|免费|免費|订阅|訂閱|积分|積分/i;
  const leaves = (value: unknown): string[] => (typeof value === "object" && value !== null ? Object.values(value).flatMap(leaves) : [String(value)]);
  it("never calls anything free and never calls the user's account a subscription", () => {
    for (const locale of LOCALES) {
      const dictionary = json(`ui/src/i18n/${locale}.json`);
      for (const [root, path] of ROOTS) {
        let node: unknown = dictionary[root];
        for (const key of path) node = (node as Record<string, unknown>)[key];
        for (const text of leaves(node)) assert.doesNotMatch(text, BANNED, `${locale} ${root}${path.length ? "." + path.join(".") : ""}: ${text}`);
      }
    }
  });
  it("has the same new keys in all four languages", () => {
    const keys = ["restore.title", "restore.done", "hold.reattach.body", "form.creditsHint", "result.replaceDraft.body", "runSteps.dismiss"];
    for (const locale of LOCALES) {
      const dictionary = json(`ui/src/i18n/${locale}.json`);
      for (const key of keys) {
        const value = key.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], dictionary);
        assert.equal(typeof value, "string", `${locale}: ${key}`);
      }
    }
  });
});

describe("file and function sizes", () => {
  const FILES = [
    "ui/src/lib/restoreModel.ts", "ui/src/lib/restoreSource.ts", "ui/src/lib/resultReference.ts", "ui/src/lib/editAgainModel.ts", "ui/src/lib/api-results.ts", "ui/src/lib/heldResult.ts", "ui/src/lib/formFieldLabel.ts",
    "ui/src/store/settingsRestore.ts", "ui/src/store/reattachFlow.ts", "ui/src/store/editAgain.ts", "ui/src/store/storeFormRun.ts", "ui/src/store/storeClassicHold.ts", "ui/src/store/applyFormBindings.ts", "ui/src/store/promptFocus.ts",
    "ui/src/components/ResultActions.tsx", "ui/src/components/ResultMetadataModal.tsx", "ui/src/components/GalleryImageTile.tsx", "ui/src/components/PromptComposer.tsx", "ui/src/components/HistoryStrip.tsx", "ui/src/components/restore/SettingsRestoreDialog.tsx",
    "ui/src/components/result/ResultChainOverlay.tsx", "ui/src/components/result/ExecutionInfo.tsx",
    "ui/src/lib/resultActions/handlers.ts", "ui/src/lib/resultActions/run.ts", "ui/src/lib/resultActions/otherModel.ts", "ui/src/components/result/ResultActionRow.tsx",
    "ui/src/components/result/useResultExtras.tsx", "ui/src/components/result/useVideoWork.ts", "ui/src/components/result/OtherModelCta.tsx", "ui/src/components/library/CompareView.tsx",
    "ui/src/components/composer/ReferenceTray.tsx", "ui/src/components/composer/attachDroppedResult.ts", "ui/src/components/composer/usePromptFocus.ts", "ui/src/components/classic/CreateWorkspace.tsx",
    "ui/src/components/run-plan/RunPlanDialog.tsx", "ui/src/styles/result-restore.css",
  ];
  /** These hold components that were far over 50 lines before this step (it made them shorter, not short enough); they are held to the file size only. */
  const FUNCTION_EXEMPT = new Set(["ui/src/components/ResultActions.tsx", "ui/src/components/GalleryImageTile.tsx", "ui/src/components/HistoryStrip.tsx", "ui/src/components/PromptComposer.tsx", "ui/src/components/ResultMetadataModal.tsx", "ui/src/components/run-plan/RunPlanDialog.tsx", "ui/src/store/storeFormRun.ts", "ui/src/store/storeClassicHold.ts", "ui/src/styles/result-restore.css"]);
  it("keeps every file this step added or grew under 500 lines, and never grows a file that was already at the limit", () => {
    for (const file of FILES) assert.ok(read(file).split("\n").length < 500, file);
    assert.ok(read("ui/src/styles/node-workspace.css").trimEnd().split("\n").length <= 500, "node-workspace.css was at the limit before this step");
    assert.doesNotMatch(read("ui/src/styles/node-workspace.css"), /image-node__ref-role/, "the new rule lives in result-restore.css");
  });
  it("keeps every top-level function of the files this step wrote under 50 lines", () => {
    const tooLong: string[] = [];
    for (const file of FILES.filter((name) => !FUNCTION_EXEMPT.has(name))) {
      const lines = read(file).split("\n");
      lines.forEach((line, index) => {
        if (!/^(?:export )?(?:async )?function \w+|^(?:export )?const \w+ = (?:async )?(?:<[^>]*>)?\(.*=> \{$/.test(line)) return;
        const end = lines.findIndex((candidate, at) => at > index && /^\};?$/.test(candidate));
        if (end - index + 1 >= 50) tooLong.push(`${file}:${index + 1} ${line.slice(0, 60)} (${end - index + 1} lines)`);
      });
    }
    assert.deepEqual(tooLong, []);
  });
  it("does not squeeze this step's imports into the composer's lines to stay under the limit", () => {
    const lines = read("ui/src/components/PromptComposer.tsx").split("\n");
    for (const line of lines.filter((candidate) => /openResultByFilename|attachDroppedResult|usePromptFocus/.test(candidate) && candidate.startsWith("import"))) assert.equal((line.match(/\bimport\b/g) ?? []).length, 1, line);
  });
});
