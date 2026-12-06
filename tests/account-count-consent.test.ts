import assert from "node:assert/strict";
import { test } from "node:test";
import { loadUiModule } from "./_renderUi.ts";
import type { AccountCountModel } from "../ui/src/lib/accountCountConsent.ts";

interface Fixture {
  model(patch: Record<string, unknown>): AccountCountModel | null;
  confirm(patch: Record<string, unknown>, accept: boolean, change?: Record<string, unknown>): Promise<{ ok: boolean; asks: number; notices: number }>;
}
const fixture = () => loadUiModule<Fixture>(`
  import { accountCountModel, confirmAccountCount } from "./ui/src/lib/accountCountConsent";
  const base = { provider: "oauth", imageModel: "gpt-6-luna", prompt: "test", count: 1,
    multimode: false, promptMode: "direct", history: [], imageLaneControls: { batchN: false }, getResolvedSize: () => "1024x1024" };
  export const model = (patch) => accountCountModel({ ...base, ...patch });
  export async function confirm(patch, accept, change) {
    let asks = 0, notices = 0; const state = { ...base, ...patch, showToast: () => { notices++; } };
    const ok = await confirmAccountCount(() => state, async () => { asks++; if (change) Object.assign(state, change); return accept; });
    return { ok, asks, notices };
  }
`);

test("five images and batch mode ask before execution, cancel sends nothing", async () => {
  const f = await fixture();
  assert.deepEqual(await f.confirm({ count: 4 }, true), { ok: true, asks: 0, notices: 0 });
  assert.deepEqual(await f.confirm({ count: 5 }, false), { ok: false, asks: 1, notices: 0 });
  assert.deepEqual(await f.confirm({ count: 5 }, true), { ok: true, asks: 1, notices: 0 });
  assert.deepEqual(await f.confirm({ count: 1, imageLaneControls: { batchN: true } }, true), { ok: true, asks: 1, notices: 0 });
  assert.deepEqual(await f.confirm({ provider: "fal", count: 5 }, true), { ok: true, asks: 0, notices: 0 });
});
test("a changed count or prompt invalidates the accepted request", async () => {
  const f = await fixture();
  assert.deepEqual(await f.confirm({ count: 5 }, true, { count: 6 }), { ok: false, asks: 1, notices: 1 });
  assert.deepEqual(await f.confirm({ count: 5 }, true, { prompt: "changed" }), { ok: false, asks: 1, notices: 1 });
});
test("the estimate distinguishes planning and uses only known same-model Grok usage", async () => {
  const f = await fixture();
  assert.equal(f.model({ promptMode: "auto", count: 2 })?.planner, true);
  const item = (model: string, ticks: unknown) => ({ provider: "grok", model, usage: { grok_cost_usd_ticks: ticks } });
  const model = f.model({ provider: "grok", imageModel: "grok-model", count: 3,
    history: [item("grok-model", 10), item("grok-model", 20), item("other", 1000), item("grok-model", "30")] });
  assert.equal(model?.ticks, 45);
  assert.equal(model?.planner, false);
  assert.equal(f.model({ provider: "grok", count: 3 })?.ticks, null);
  assert.equal(f.model({ provider: "grok-api", count: 3 }), null);
});
