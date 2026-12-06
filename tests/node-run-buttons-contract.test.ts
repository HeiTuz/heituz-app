import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const batchBar = readFileSync("ui/src/components/NodeBatchBar.tsx", "utf-8");
const runBar = readFileSync("ui/src/components/node-canvas/NodeRunBar.tsx", "utf-8");
const toolbox = readFileSync("ui/src/components/node-canvas/NodeSelectionToolbox.tsx", "utf-8");
const locales = Object.fromEntries(["ko", "en", "zh-Hans", "zh-Hant"].map((name) => [
  name, JSON.parse(readFileSync(`ui/src/i18n/${name}.json`, "utf-8")) as { nodeBatch: Record<string, string> },
]));

describe("run buttons: one selected node keeps only its own generate button and the top Run (U6-5)", () => {
  it("the bottom bar appears for two or more selected nodes, or for a selected edge", () => {
    assert.match(batchBar, /const multiple = selectedIds\.length >= 2;/);
    assert.match(batchBar, /if \(!multiple && selectedEdgeIds\.length === 0\) return null;/);
    assert.match(batchBar, /\{multiple \? \(/);
  });

  it("stopping a run plan moved from the bar to the top Run bar, so a single node's plan can still be stopped", () => {
    assert.doesNotMatch(batchBar, /cancelNodeRunPlan|nodeRun\.stop/);
    assert.match(runBar, /nodeRunPlan\?\.requestId/);
    assert.match(runBar, /cancelNodeRunPlan\(\)/);
    assert.match(runBar, /t\("nodeRun\.stop"\)/);
  });

  it("the toolbox and context menu for one node no longer start runs; several nodes keep Generate missing / Regenerate", () => {
    const single = toolbox.slice(toolbox.indexOf("{single ? <>"), toolbox.indexOf("</> : <>"));
    assert.doesNotMatch(single, /runNodePlan|node\.runUpstream|node\.runDirty/);
    const multi = toolbox.slice(toolbox.indexOf("</> : <>"), toolbox.indexOf("</>}"));
    assert.match(multi, /run\("missing-only"\)/);
    assert.match(multi, /run\("regenerate-all"\)/);
  });
});

describe("selection bar count (U6-6)", () => {
  it("the third number is the unselected downstream count, and says so in every locale", () => {
    assert.match(locales.ko.nodeBatch.summary, /하류 \{stale\}개/);
    assert.doesNotMatch(locales.ko.nodeBatch.summary, /변경/);
    assert.match(locales.en.nodeBatch.summary, /Downstream \{stale\}/);
    assert.match(locales["zh-Hans"].nodeBatch.summary, /下游 \{stale\}/);
    assert.match(locales["zh-Hant"].nodeBatch.summary, /下游 \{stale\}/);
    for (const [name, locale] of Object.entries(locales)) {
      assert.ok(locale.nodeBatch.summaryTitle, `${name} explains what downstream means`);
    }
    assert.match(batchBar, /getUnselectedDownstreamIds\(edges, selectedIds\)\.length/);
    assert.match(batchBar, /title=\{t\("nodeBatch\.summaryTitle"\)\}/);
  });
});
