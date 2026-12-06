import assert from "node:assert/strict";
import { test } from "node:test";
import { buildServerModelCapabilities } from "../lib/modelCapabilities.ts";
import { activeCapabilityOf } from "../ui/src/lib/capabilityFacts.ts";
import { loadRealStorePage } from "./_realStorePage.ts";

/**
 * I6, the default lane: what a fresh install selects is always a model on the user's
 * own account, whatever the credit state is. Credits are chosen, never the starting point. The store is drawn from empty storage, as a first
 * launch finds it, and the selection it starts with is read against the server's own capability list.
 */

const capabilities = buildServerModelCapabilities(12).capabilities;

interface Page {
  /** The selection a store starts with when nothing is stored. */
  fresh(): { provider: string; imageModel: string; videoModelSelected: unknown };
  /** The same after the lane catalog and the credit read have answered (a signed-in account with credits, the lane ready). */
  afterReads(): Promise<{ provider: string; imageModel: string }>;
}

const load = (buildEnv: string): Promise<Page> => loadRealStorePage<Page>(`
  import { useAppStore } from "./ui/src/store/useAppStore";
  import { refreshLaneCatalog, subscribeLaneCatalog } from "./ui/src/lib/laneCatalog.ts";
  import { refreshCreditPlan } from "./ui/src/hooks/useCreditPlan.ts";
  const pick = (state) => ({ provider: state.provider, imageModel: state.imageModel, videoModelSelected: state.videoModelSelected });
  export const fresh = () => pick(useAppStore.getInitialState());
  export async function afterReads() {
    const balance = { available: 70, granted: 100, held: 0, spent: 30, expired: 0, nextExpiry: null };
    globalThis.fetch = async (url) => String(url).includes("credit-plan")
      ? Response.json({ state: "ready", accountId: "acct", paymentsOpen: true, hasGrants: true, view: { balance, enrollment: null, plans: [], addons: [], everGranted: true, nextExpiring: null } })
      : Response.json({ ok: true, lanes: { fal: { status: "ready", models: { image: [], video: [] } }, oauth: { status: "ready", models: { image: [], video: [] } } } });
    subscribeLaneCatalog(() => {});
    await refreshLaneCatalog(); await refreshCreditPlan();
    return pick(useAppStore.getState());
  }`, buildEnv);

for (const [name, buildEnv] of [["a product build", "{}"], ["a development build", '{"DEV":true}']] as const) {
  test(`${name}: a fresh install starts on a model of the user's own account, never on credits`, async () => {
    const page = await load(buildEnv);
    const start = page.fresh();
    assert.notEqual(start.provider, "fal", "the credit lane is not the starting lane");
    const capability = activeCapabilityOf({ modelCapabilities: capabilities, ...start } as never);
    assert.ok(capability, `${start.provider} / ${start.imageModel} is in the capability list`);
    assert.equal(capability.billing, "subscription", "the starting model bills the user's own account");
    assert.equal(start.videoModelSelected, false, "and it is an image model");
  });

  test(`${name}: the credit state and the lane catalog answering do not move the starting selection`, async () => {
    const page = await load(buildEnv);
    const before = page.fresh();
    const after = await page.afterReads();
    assert.equal(after.provider, before.provider, "a signed-in account with credits and a ready credit lane still starts on the account lane");
    assert.equal(after.imageModel, before.imageModel);
  });
}
