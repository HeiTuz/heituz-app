import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { phosphorPaths } from "../ui/src/components/icons/phosphorPaths.ts";
import {
  RESULT_ACTIONS, actionsFor, availabilityFor, resultActionDef,
  type ResultActionContext, type ResultActionId, type ResultSurface,
} from "../ui/src/lib/resultActions/catalog.ts";
import { ResultActionNotWired, runResultAction, type ResultActionDeps } from "../ui/src/lib/resultActions/run.ts";
import type { EditOrigin, EditSurface } from "../ui/src/lib/editSession.ts";
import type { GenerateItem } from "../ui/src/types.ts";

const readText = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const image = { image: "/generated/a.png", url: "/generated/a.png", filename: "a.png", createdAt: 1 } as unknown as GenerateItem;
const video = { image: "/generated/a.mp4", url: "/generated/a.mp4", filename: "a.mp4", mediaType: "video", createdAt: 1 } as unknown as GenerateItem;
const context = (surface: ResultSurface, over: Partial<ResultActionContext> = {}): ResultActionContext =>
  ({ surface, held: false, workflowSessionOpen: true, devUi: false, ...over });

const IDS: readonly ResultActionId[] = [
  "vary", "rerun", "restore", "edit", "editCanvas", "toWorkflowNew", "toWorkflowAppend",
  "toVideo", "addReference", "save", "copy", "info", "showInLibrary", "compare", "trash",
];
const REASONS = ["held", "noWorkflowSession", "needsTwo", "notImage"] as const;
const LOCALES = ["ko", "en", "zh-Hans", "zh-Hant"] as const;

/** The placement table of plan 2.4, written out once more here so the catalog is checked against the plan and not against itself. */
const STANDALONE_MORE: readonly ResultActionId[] = [
  "rerun", "restore", "addReference", "toVideo", "toWorkflowNew", "toWorkflowAppend", "editCanvas", "copy", "info", "trash",
];
const TABLE: ReadonlyArray<readonly [ResultSurface, readonly ResultActionId[], readonly ResultActionId[], readonly ResultActionId[]]> = [
  ["create", ["vary", "edit"], ["save"], STANDALONE_MORE],
  ["libraryInfo", ["vary", "edit"], ["save"], STANDALONE_MORE],
  ["sequenceCell", ["vary", "edit"], ["save"], STANDALONE_MORE],
  ["libraryTile", ["vary", "edit"], ["save"], STANDALONE_MORE],
  ["styles", ["edit", "vary"], ["save"], ["toWorkflowNew"]],
  ["agent", ["edit", "toWorkflowNew"], ["save"], ["showInLibrary", "vary", "trash"]],
];

function dotted(root: unknown, key: string): unknown {
  return key.split(".").reduce<unknown>((node, part) => (node && typeof node === "object" ? (node as Record<string, unknown>)[part] : undefined), root);
}

describe("result action dictionary", () => {
  it("has the fifteen ids once each, with a label key of the agreed shape and a known icon", () => {
    assert.deepEqual(RESULT_ACTIONS.map((entry) => entry.id), IDS);
    assert.equal(new Set(RESULT_ACTIONS.map((entry) => entry.id)).size, 15);
    for (const entry of RESULT_ACTIONS) {
      assert.equal(entry.labelKey, `result.action.${entry.id}`);
      assert.ok(entry.icon in phosphorPaths, `${entry.id} icon ${entry.icon}`);
      assert.equal(resultActionDef(entry.id), entry);
    }
  });

  it("has every label and every reason in the four locales", () => {
    const keys = [...RESULT_ACTIONS.map((entry) => entry.labelKey), ...REASONS.map((reason) => `result.unavailable.${reason}`)];
    for (const locale of LOCALES) {
      const dictionary = JSON.parse(readText(`ui/src/i18n/${locale}.json`));
      for (const key of keys) {
        const value = dotted(dictionary, key);
        assert.ok(typeof value === "string" && value.trim() !== "", `${locale} ${key}`);
      }
    }
  });

  for (const [surface, primary, secondary, more] of TABLE) {
    it(`places the actions on ${surface} as the plan's table does`, () => {
      const shown = actionsFor(image, context(surface));
      assert.deepEqual(shown.primary.map((entry) => entry.def.id), primary);
      assert.deepEqual(shown.secondary.map((entry) => entry.def.id), secondary);
      assert.deepEqual(shown.more.map((entry) => entry.def.id), more);
      for (const [tier, ids] of [["primary", primary], ["secondary", secondary], ["more", more]] as const) {
        for (const id of ids) assert.equal(resultActionDef(id).tierOn(surface), tier, `${surface} ${id}`);
      }
    });
  }

  it("lists each action on a surface once and leaves the others unlisted", () => {
    for (const [surface, primary, secondary, more] of TABLE) {
      const listed = new Set([...primary, ...secondary, ...more]);
      for (const entry of RESULT_ACTIONS) {
        if (listed.has(entry.id)) continue;
        // Compare is the one action with no place of its own: the tile lists it only in selection mode.
        assert.equal(entry.tierOn(surface), entry.id === "compare" && surface === "libraryTile" ? "more" : null, `${surface} ${entry.id}`);
      }
    }
  });
});

describe("result action availability", () => {
  const reasonOf = (id: ResultActionId, item: GenerateItem, ctx: ResultActionContext): string | null => {
    const answer = availabilityFor(id, item, ctx);
    return "reasonKey" in answer ? answer.reasonKey : null;
  };

  it("answers ok for every action on an ordinary image in an ordinary context", () => {
    for (const entry of RESULT_ACTIONS) {
      const ctx = entry.id === "compare" ? context("libraryTile", { selectionCount: 2 }) : context("create");
      assert.deepEqual(entry.availability(image, ctx), { ok: true }, entry.id);
    }
  });

  it("refuses only run-again over a request in doubt, on every surface", () => {
    for (const [surface] of TABLE) {
      const ctx = context(surface, { held: true });
      for (const entry of RESULT_ACTIONS) {
        const expected = entry.id === "rerun" ? "result.unavailable.held" : entry.id === "compare" ? "result.unavailable.needsTwo" : null;
        assert.equal(reasonOf(entry.id, image, ctx), expected, `${surface} ${entry.id}`);
      }
    }
  });

  it("refuses adding to the current workflow when no workflow is open", () => {
    assert.equal(reasonOf("toWorkflowAppend", image, context("create", { workflowSessionOpen: false })), "result.unavailable.noWorkflowSession");
    assert.equal(reasonOf("toWorkflowAppend", image, context("create", { workflowSessionOpen: true })), null);
    assert.equal(reasonOf("toWorkflowNew", image, context("create", { workflowSessionOpen: false })), null);
  });

  it("asks for exactly two pictures to compare", () => {
    for (const count of [undefined, 0, 1, 3, 4]) {
      assert.equal(reasonOf("compare", image, context("libraryTile", { selectionCount: count })), "result.unavailable.needsTwo", String(count));
    }
    assert.equal(reasonOf("compare", image, context("libraryTile", { selectionCount: 2 })), null);
  });

  it("lists compare only while the library is in selection mode", () => {
    const ids = (ctx: ResultActionContext) => actionsFor(image, ctx).more.map((entry) => entry.def.id);
    assert.ok(!ids(context("libraryTile")).includes("compare"));
    assert.ok(ids(context("libraryTile", { selectionCount: 1 })).includes("compare"));
    const two = actionsFor(image, context("libraryTile", { selectionCount: 2 })).more.find((entry) => entry.def.id === "compare");
    assert.deepEqual(two?.availability, { ok: true });
  });

  it("tells a video that the picture-only actions work on images only, and leaves the others", () => {
    const pictureOnly: readonly ResultActionId[] = ["rerun", "restore", "edit", "editCanvas", "toWorkflowNew", "toWorkflowAppend", "toVideo"];
    for (const entry of RESULT_ACTIONS) {
      const ctx = context("create", { selectionCount: 2 });
      const expected = pictureOnly.includes(entry.id) ? "result.unavailable.notImage" : null;
      assert.equal(reasonOf(entry.id, video, ctx), expected, entry.id);
    }
  });

  it("gives every reason key a word in the dictionary, and no other reason is produced", () => {
    const seen = new Set<string>();
    const items = [image, video];
    const ctxs = [context("create"), context("create", { held: true, workflowSessionOpen: false }), context("libraryTile", { selectionCount: 1 })];
    for (const item of items) for (const ctx of ctxs) for (const entry of RESULT_ACTIONS) {
      const reason = reasonOf(entry.id, item, ctx);
      if (reason) seen.add(reason);
    }
    assert.deepEqual([...seen].sort(), REASONS.map((reason) => `result.unavailable.${reason}`).sort());
  });
});

describe("running an action", () => {
  type Call = { item: GenerateItem; surface: EditSurface; origin: EditOrigin };
  const depsFor = (surface: ResultSurface, calls: Call[], extra: Partial<ResultActionDeps> = {}): ResultActionDeps => ({
    t: (key) => key,
    surface,
    openEditSession: async (item, options) => { calls.push({ item, ...options }); return true; },
    offerTarget: () => assert.fail("running an action offers no target by itself"),
    ...extra,
  });

  const ORIGINS: ReadonlyArray<readonly [ResultSurface, EditOrigin]> = [
    ["create", "create"], ["sequenceCell", "sequence"], ["libraryTile", "library"], ["libraryInfo", "library"], ["styles", "styles"], ["agent", "agent"],
  ];

  for (const [surface, origin] of ORIGINS) {
    it(`opens the editor and the canvas tool from ${surface} with origin ${origin}`, async () => {
      const calls: Call[] = [];
      await runResultAction("edit", image, depsFor(surface, calls));
      await runResultAction("editCanvas", image, depsFor(surface, calls));
      assert.deepEqual(calls, [{ item: image, surface: "photo", origin }, { item: image, surface: "canvas", origin }]);
    });
  }

  it("refuses the actions a surface has to wire, with a typed error naming the action", async () => {
    const handled: readonly ResultActionId[] = ["rerun", "save", "copy", "info", "trash", "compare", "showInLibrary", "toWorkflowAppend"];
    for (const id of handled) {
      await assert.rejects(runResultAction(id, image, depsFor("create", [])), (error) => {
        assert.ok(error instanceof ResultActionNotWired);
        assert.equal(error.actionId, id);
        return true;
      }, id);
    }
  });

  it("runs the handler the surface gave, with the item and the deps", async () => {
    const seen: Array<[GenerateItem, ResultActionDeps]> = [];
    const deps = depsFor("agent", [], { toWorkflowAppend: (item, given) => { seen.push([item, given]); } });
    await runResultAction("toWorkflowAppend", image, deps);
    assert.equal(seen.length, 1);
    assert.equal(seen[0][0], image);
    assert.equal(seen[0][1], deps);
  });
});

describe("what the dictionary may import and do", () => {
  const dir = "ui/src/lib/resultActions";
  const files = readdirSync(new URL(`../${dir}`, import.meta.url)).map((name) => `${dir}/${name}`);
  const importsOf = (source: string): string[] => [...source.matchAll(/^import\s[^;]*?from\s+"([^"]+)"/gm)].map((match) => match[1]);

  it("keeps the catalog free of React and the stores", () => {
    const imports = importsOf(readText(`${dir}/catalog.ts`));
    assert.deepEqual(imports.sort(), ["../../components/icons/phosphorPaths", "../../types", "../videoMedia"]);
  });

  it("loads only types when run.ts is imported; the app store is read when an action runs", () => {
    const statics = [...readText(`${dir}/run.ts`).matchAll(/^import\s.*$/gm)].map((match) => match[0]);
    assert.ok(statics.length > 0);
    for (const line of statics) assert.match(line, /^import type /, line);
  });

  it("sends nothing itself: no fetch, no /api/ path, no POST, in the dictionary or its hook", () => {
    for (const file of [...files, "ui/src/hooks/useResultActions.ts"]) {
      assert.doesNotMatch(readText(file), /\bfetch\s*\(|\/api\/|\bPOST\b|XMLHttpRequest|sendBeacon/, file);
    }
  });

  it("does not use the old chaining module", () => {
    for (const file of [...files, "ui/src/hooks/useResultActions.ts"]) {
      assert.doesNotMatch(readText(file), /resultChaining/, file);
    }
  });

  it("takes the words for its two dynamic translations from the dictionary's own keys", () => {
    const hook = readText("ui/src/hooks/useResultActions.ts");
    const dynamic = [...hook.matchAll(/\bt\(([^")][^)]*)\)/g)].map((match) => match[1]);
    assert.deepEqual(dynamic.sort(), ["availability.reasonKey", "def.labelKey"]);
  });
});
