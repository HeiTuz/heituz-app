import { expect, test, type Locator, type Page } from "@playwright/test";
import { startFlow } from "./_flowSteps";
import { fixture as serveAgent, PHONE, TALK } from "./_agentFixture";
import { prepareFlowPage, serveImageAccounts } from "./fixtures/flow";
import { measureAll } from "./fixtures/form-language/_probe";
import { probes as B6 } from "./fixtures/form-language/B6";

/**
 * From an agent result to a workflow (plan v2 F9), driven the way a user does and counted with `flow.*` only.
 *   F9  a result of the conversation goes to a new workflow in one action: "new workflow" in the row under the result (a main action of the
 *       agent row, beside "edit"), and the workflow that opens holds that result as its root node. Nothing is generated on the way: no request
 *       that starts a generation or an edit leaves the page.
 * The conversation is a stored one served by `_agentFixture`; the agent's own writes are refused there, and the generation routes are refused
 * here and recorded.
 */

/** Refuses every request that would start a generation, an edit or a run, and returns the list of them (it must stay empty). */
async function refuseGenerations(page: Page): Promise<string[]> {
  const sent: string[] = [];
  await page.route("**/api/**", (route) => {
    const request = route.request();
    if (request.method() === "POST" && /\/(generate|edit|mpw\/prepare|runs|video)(?:$|[/?])/.test(request.url())) {
      sent.push(request.url());
      return route.fulfill({ status: 400, json: { error: "Unexpected generation" } });
    }
    return route.fallback();
  });
  return sent;
}

/** The row of the result action dictionary in `scope`. */
const actionsRow = (scope: Locator) => scope.getByRole("group", { name: "이 결과로 할 수 있는 일" });

/** The workflow screen holds one node, and it shows the picture that was pressed. */
async function expectRootNodeOf(page: Page, pictureId: string): Promise<void> {
  await expect(page.locator(".app")).toHaveAttribute("data-ui-mode", "node");
  expect(new URL(page.url()).hash).toBe("#node");
  const nodes = page.getByTestId(/^rf__node-/);
  await expect(nodes).toHaveCount(1);
  await expect(nodes.locator("img").first()).toHaveAttribute("src", new RegExp(`${pictureId}-drawn`));
}

test.beforeEach(async ({ page }) => {
  await prepareFlowPage(page);
  await serveImageAccounts(page, "chatgpt");
});

test("F9: an agent result goes to a new workflow in one action, and is its root node", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await serveAgent(page, "ready", TALK);
  const generations = await refuseGenerations(page);
  // The result area beside the conversation shows the picture being edited (the first of the conversation's four).
  const area = page.getByRole("region", { name: "결과", exact: true });
  const row = actionsRow(area);
  const toWorkflow = row.getByRole("button", { name: "새 워크플로로", exact: true });
  await expect(toWorkflow).toBeEnabled();
  // It stands beside "edit" as a main action, not behind "more".
  await expect(row.getByRole("button", { name: "편집", exact: true })).toBeVisible();

  const flow = startFlow(page);
  await flow.click(toWorkflow);
  expect(flow.count()).toBe(1);
  expect(await flow.modalCount()).toBe(0);
  await expectRootNodeOf(page, "i1");
  expect(generations).toEqual([]);
});

test("F9 on a phone: the row under a result in the conversation does the same in one action", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await serveAgent(page, "ready", TALK);
  const generations = await refuseGenerations(page);
  // The second single result of the conversation (the first of the four is a set of one, and the set of two has no row of its own).
  const rows = actionsRow(page.getByRole("log", { name: "대화 내용" }));
  await expect(rows).toHaveCount(2);

  const flow = startFlow(page);
  await flow.click(rows.nth(1).getByRole("button", { name: "새 워크플로로", exact: true }));
  expect(flow.count()).toBe(1);
  await expectRootNodeOf(page, "i2");
  expect(generations).toEqual([]);
});

// The form-language probes of this screen (fixtures/form-language/B6.ts): they need a conversation on screen, so they run here and not in the shared
// ui-form-language.spec.ts, which opens a screen by its hash alone.
for (const probe of B6) {
  test(`B6 probe ${probe.id}`, async ({ page }) => {
    await page.setViewportSize(probe.viewport ?? { width: 1280, height: 800 });
    await serveAgent(page, "ready", TALK);
    await expect(page.locator(probe.selector).first(), `${probe.selector} is on the ${probe.hash} screen`).toBeVisible();
    const measured = await measureAll(page, probe);
    expect(measured.length, "matches").toBeGreaterThan(0);
    for (const [at, one] of measured.entries()) {
      const where = `match ${at + 1} of ${measured.length}`;
      if (probe.height !== undefined) expect(one.height, `${where} height`).toBe(probe.height);
      if (probe.width !== undefined) expect(one.width, `${where} width`).toBe(probe.width);
      if (probe.radius !== undefined) expect(one.radius, `${where} radius`).toBe(probe.radius);
      if (probe.astryx !== undefined) expect(one.astryx, `${where} drawn by an astryx component`).toBe(probe.astryx);
    }
  });
}
