import assert from "node:assert/strict";
import { test } from "node:test";
import { buildServerModelCapabilities } from "../lib/modelCapabilities.ts";
import { creditRowsOf, type CreditRows } from "../ui/src/lib/creditRow.ts";
import type { CreditSurfaceState } from "../ui/src/lib/creditPlanModel.ts";
import { buildCoreLaneGroups } from "../ui/src/lib/laneRows.ts";
import { selectorRowsOf } from "../ui/src/components/genModelSelect/selectorRows.ts";
import type { LaneConnection } from "../ui/src/lib/subscriptionConnection.ts";

/**
 * U6e: the lanes a user cannot run right now (an account to connect, a credit lane before the plans exist, a lane status badge)
 * leave the top of the provider list for one "unavailable" group that closes the list. The
 * selected lane keeps its row there, so the closed select never goes blank.
 */

const capabilities = buildServerModelCapabilities(12).capabilities;
const t = (key: string) => key;
const ready = { status: "ready" as const, models: { image: [], video: [] } };
const catalog = { oauth: ready, grok: ready, fal: ready };
/** The credit rows of a credit state; the words are the keys. */
const creditIn = (state: CreditSurfaceState): CreditRows => creditRowsOf(state, t, false);
const values = (group: { items: Array<{ value: string }> } | undefined) => group?.items.map((item) => item.value) ?? [];

test("a disconnected account lane and a credit lane that cannot be asked at all move to the trailing unavailable group", () => {
  const connectionOf = (lane: string): LaneConnection => (lane === "grok" ? "disconnected" : "connected");
  const groups = buildCoreLaneGroups({ t, devUi: false, laneCatalog: catalog, capabilities, connectionOf, selectedLane: "oauth", credit: creditIn("unavailable") });
  assert.equal(groups[0]?.label, "model.coreProviders");
  assert.deepEqual(values(groups[0]), ["core:oauth"], "only the lane that can run stays on top");
  const last = groups.at(-1);
  assert.equal(last?.label, "model.unavailableGroup");
  assert.equal(last?.trailing, true);
  assert.deepEqual(values(last), ["core:grok", "core:fal"]);
  assert.ok(last?.items.every((item) => item.disabled !== true || item.value === "core:fal"), "account lanes are still pickable: picking one is how its connect button shows");
});

test("with every account connected only a credit lane with no cloud is unavailable; an unknown account is not judged, and a signed-out or unregistered credit lane is picked like any other", () => {
  const groups = buildCoreLaneGroups({ t, devUi: false, laneCatalog: catalog, capabilities, connectionOf: () => "unknown", selectedLane: "oauth", credit: creditIn("unavailable") });
  assert.deepEqual(values(groups[0]), ["core:oauth", "core:grok"]);
  assert.deepEqual(values(groups.at(-1)), ["core:fal"]);
  for (const state of ["loading", "signedOut", "betaRequired", "readyBeta", "ready", "error"] as const) {
    const open = buildCoreLaneGroups({ t, devUi: false, laneCatalog: catalog, capabilities, connectionOf: () => "unknown", selectedLane: "oauth", credit: creditIn(state) });
    assert.deepEqual(values(open[0]), ["core:oauth", "core:grok", "core:fal"], state);
    assert.equal(open.some((group) => group.trailing), false, `${state}: nothing is left for the unavailable group`);
  }
});

test("the selected lane stays listed in the unavailable group, and the group closes the list", () => {
  const rows = selectorRowsOf({
    t, devUi: false,
    selection: {
      provider: "grok", imageModel: "grok-imagine-image", videoModel: false,
      comfyWorkflow: null, comfyVideoWorkflow: null, capabilities, reasoningEffort: null,
    } as unknown as Parameters<typeof selectorRowsOf>[0]["selection"],
    laneSnapshot: { catalog, phase: "ready" } as unknown as Parameters<typeof selectorRowsOf>[0]["laneSnapshot"],
    effortInMenu: false, chipsBesideSelects: true,
    connectionOf: (lane: string): LaneConnection => (lane === "grok" ? "disconnected" : "connected"),
    credit: creditIn("unavailable"),
  });
  assert.equal(rows.providerValue, "core:grok");
  const labels = rows.providerGroups.map((group) => group.label);
  assert.deepEqual(labels, ["model.coreProviders", "model.unavailableGroup"]);
  assert.ok(values(rows.providerGroups.at(-1)).includes("core:grok"), "the selected lane is still a row of the list");
});
