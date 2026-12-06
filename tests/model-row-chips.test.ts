import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { buildServerModelCapabilities } from "../lib/modelCapabilities.ts";
import { selectModelCapability } from "../shared/capability/select.ts";
import { MODEL_CHIP_KINDS, PRODUCT_EXCLUDED_LANES, chipsOf, isDevLane, laneCapabilityOf, modelRowsForBuild, type RowChipContext } from "../ui/src/lib/modelRowChips.ts";
import { laneConnectionOf } from "../ui/src/lib/subscriptionConnection.ts";
import { loadUiModule } from "./_renderUi.ts";

/**
 * The billing chip of a model-list row (P5b S11b): which of the five chips a row gets, which lanes the product build leaves out,
 * and how a lane's connection is judged. The selector itself, rendered with its real callbacks, is in
 * selector-comfy-admission.test.ts.
 */

const capabilities = buildServerModelCapabilities(12).capabilities;
const capabilityOf = (lane: string, model: string) => {
  const found = selectModelCapability(capabilities, { lane, model });
  assert.ok(found, `${lane}/${model}`);
  return found;
};
const luna = capabilityOf("oauth", "gpt-6-luna");
const falEntry = laneCapabilityOf(capabilities, "fal");
const context: RowChipContext = { devUi: false, devLane: false, connection: "unknown", laneReady: true, listLoaded: true };

test("a row gets one of five chips by its capability, its account and its credit state", () => {
  assert.deepEqual(chipsOf(luna, context), ["account"]);
  assert.deepEqual(chipsOf(luna, { ...context, connection: "connected" }), ["account"]);
  assert.deepEqual(chipsOf(luna, { ...context, connection: "disconnected" }), ["needsConnect"]);
  assert.ok(falEntry, "fal is in the capability list");
  // "Coming soon" is only a credit row that cannot be asked at all: the credit state is unavailable. Any other state is a credits row.
  const unavailable: RowChipContext = { ...context, creditState: "unavailable" };
  assert.deepEqual(chipsOf(falEntry, unavailable), ["credits", "soon"], "a product build with no cloud");
  assert.deepEqual(chipsOf(falEntry, { ...unavailable, devUi: true }), ["credits"], "a development build with a ready lane runs on the development price table");
  assert.deepEqual(chipsOf(falEntry, { ...unavailable, devUi: true, laneReady: false }), ["credits", "soon"]);
  for (const creditState of ["loading", "signedOut", "betaRequired", "readyBeta", "ready", "error"] as const) {
    assert.deepEqual(chipsOf(falEntry, { ...context, creditState }), ["credits"], creditState);
    assert.deepEqual(chipsOf(falEntry, { ...context, creditState, devUi: true }), ["credits"], `${creditState} in a development build`);
    assert.deepEqual(chipsOf(falEntry, { ...context, creditState, laneReady: false }), ["credits"], `${creditState}: a lane that is not ready says so with its own badge, not with "coming soon"`);
  }
  assert.deepEqual(chipsOf(falEntry, context), ["credits"], "with no read yet the newest shared read decides, and that is not unavailable");
  assert.deepEqual(chipsOf(undefined, context), ["unverified"]);
  assert.deepEqual(chipsOf(undefined, { ...context, listLoaded: false }), [], "before the list arrives a missing entry is not yet a finding");
  const seen = new Set([luna, falEntry, undefined].flatMap((capability) => [
    ...chipsOf(capability, unavailable), ...chipsOf(capability, { ...unavailable, connection: "disconnected", devUi: true }),
  ]));
  assert.deepEqual([...seen].sort(), [...MODEL_CHIP_KINDS].sort());
});

test("a development lane carries no billing chip, only the 'not verified' one when nothing backs it", () => {
  const nai = laneCapabilityOf(capabilities, "nai");
  assert.deepEqual(chipsOf(nai, { ...context, devLane: true }), []);
  assert.deepEqual(chipsOf(capabilityOf("kie", "gpt-image-2-text-to-image"), { ...context, devLane: true, devUi: true }), []);
  assert.deepEqual(chipsOf(undefined, { ...context, devLane: true }), ["unverified"]);
});

test("the product exclusion list holds every development-billed lane the server lists, and KIE and ComfyUI", () => {
  for (const entry of capabilities.filter((candidate) => candidate.billing === "dev")) {
    assert.ok(PRODUCT_EXCLUDED_LANES.has(entry.lane), `${entry.lane} bills as a development path`);
  }
  for (const lane of ["kie", "comfy"]) assert.ok(isDevLane(lane, []), lane);
  for (const lane of ["oauth", "grok", "fal"]) assert.equal(isDevLane(lane, capabilities), false, lane);
  assert.equal(isDevLane("oauth", null), false, "a capability list that has not loaded does not move a product lane");
  assert.equal(isDevLane("api", null), true, "or let a development lane into the product list");
  const grown = [{ ...luna, lane: "newlane", billing: "dev" as const }];
  assert.equal(isDevLane("newlane", grown), true, "a lane the server grows with development billing joins them");
});

test("a product build lists no development lane's model rows, keeps the selected row, and a development build lists all", () => {
  const rows = ["", "api", "fal", "kie", "agy", "newlane"].map((hint) => ({ value: `m-${hint || "core"}`, ...(hint ? { providerHint: hint } : {}) }));
  const grown = [{ ...luna, lane: "newlane", billing: "dev" as const }];
  const names = (list: ReadonlyArray<{ value: string }>) => list.map((row) => row.value);
  const product = { devUi: false, capabilities, selected: undefined };
  assert.deepEqual(names(modelRowsForBuild(rows, product)), ["m-core", "m-fal", "m-newlane"], "a lane no list marks as development stays");
  assert.deepEqual(names(modelRowsForBuild(rows, { ...product, capabilities: grown })), ["m-core", "m-fal"], "a lane grown with development billing leaves the list");
  assert.deepEqual(names(modelRowsForBuild(rows, { ...product, selected: rows[1] })), ["m-core", "m-api", "m-fal", "m-newlane"], "the selected development row stays");
  assert.deepEqual(names(modelRowsForBuild(rows, { ...product, capabilities: null })), ["m-core", "m-fal", "m-newlane"], "an unloaded list still drops the excluded lanes");
  assert.deepEqual(names(modelRowsForBuild(rows, { ...product, devUi: true })), names(rows));
});

test("only a clear 'no account' marks a lane as needing a connection", () => {
  const codex = (status: string) => ({ status }) as never;
  assert.equal(laneConnectionOf("oauth", codex("ready"), null), "connected");
  assert.equal(laneConnectionOf("oauth", codex("auth_required"), null), "disconnected");
  for (const status of ["starting", "offline"]) assert.equal(laneConnectionOf("oauth", codex(status), null), "unknown", status);
  assert.equal(laneConnectionOf("oauth", null, null), "unknown");
  assert.equal(laneConnectionOf("grok", null, { status: "ready" }), "connected");
  assert.equal(laneConnectionOf("grok", null, { status: "offline", reason: "login_required" }), "disconnected");
  // Plain offline is a timeout, an unreachable api.x.ai or a dropped status request (the server sends no reason, the client's catch neither).
  assert.equal(laneConnectionOf("grok", null, { status: "offline" }), "unknown", "a network failure is not a signed-out account");
  assert.equal(laneConnectionOf("grok", null, { status: "offline", reason: "timeout" }), "unknown");
  for (const status of ["error", "no_image_model"] as const) assert.equal(laneConnectionOf("grok", null, { status }), "unknown", status);
  assert.equal(laneConnectionOf("grok", codex("auth_required"), null), "unknown", "the other account says nothing about this lane");
  assert.equal(laneConnectionOf("fal", codex("auth_required"), null), "unknown");
});

test("the chip component draws each kind with the dictionary's word in every locale", async () => {
  const mod = await loadUiModule<{ render(chips: string[], locale: string): string }>(`
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { useAppStore } from "./ui/src/store/useAppStore";
    import { ModelBillingChips } from "./ui/src/components/ModelBillingChip.tsx";
    export const render = (chips, locale) => { Object.assign(useAppStore.getState(), { locale }); return renderToStaticMarkup(createElement(ModelBillingChips, { chips })); };`);
  const words = (locale: string) => {
    const dictionary = JSON.parse(readFileSync(new URL(`../ui/src/i18n/${locale}.json`, import.meta.url), "utf8"));
    return { account: dictionary.capability.billing.subscription, credits: dictionary.capability.billing.credits,
      needsConnect: dictionary.model.needsConnect, soon: dictionary.model.soon, unverified: dictionary.model.unverified };
  };
  for (const locale of ["ko", "en", "zh-Hans", "zh-Hant"]) {
    const expected = words(locale);
    for (const kind of MODEL_CHIP_KINDS) {
      const html = mod.render([kind], locale);
      assert.ok(html.includes(`data-chip="${kind}"`), `${locale} ${kind}`);
      assert.ok(html.includes(`>${expected[kind]}<`), `${locale} ${kind} says ${expected[kind]}`);
    }
    assert.equal((mod.render(["credits", "soon"], locale).match(/capability-chip/g) ?? []).length, 2);
  }
  assert.equal(mod.render([], "ko"), "", "a row with no chip draws no empty strip");
});
