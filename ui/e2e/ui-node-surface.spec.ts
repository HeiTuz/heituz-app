import { test, expect, type Page } from "@playwright/test";
import { buildServerModelCapabilities } from "../../lib/modelCapabilities";
import { useStudioNodeHarness, serveNodeScreen, type FixtureNode } from "./_studioNodeHarness";
import { probes as B7b, type NodeProbe } from "./fixtures/form-language/B7b";
import { measureAll, DESKTOP_VIEWPORT } from "./fixtures/form-language/_probe";

/**
 * The workflow node's own surface (plan v2 B7b): a node says what it is doing in one status and offers one main action; what is made from a
 * result is one "Branch" menu and the rest is a "..." menu; a blocked node offers the fix on the spot; the heading says who pays for a run.
 * Nothing here sends a run: the harness refuses every submit. Prose is not pinned: buttons are found by their names, and states by their roles.
 */
useStudioNodeHarness();

const READY: FixtureNode = { id: "ready", x: 200, y: 120, data: {
  provider: "oauth", model: "gpt-6-luna", prompt: "a finished node", status: "ready", imageUrl: "/generated/fixture.png", elapsed: 12,
} };
const AUTH: FixtureNode = { id: "auth", x: 200, y: 120, data: {
  provider: "oauth", model: "gpt-6-luna", prompt: "needs a sign-in", status: "error", error: "login",
  errorInfo: { code: "AUTH_REQUIRED", message: "login expired", action: "auth", kind: "auth", retryable: false },
} };

const EMPTY: FixtureNode = { id: "empty", x: 200, y: 120, data: { provider: "oauth", model: "gpt-6-luna", prompt: "an empty node", status: "empty" } };

async function openNode(page: Page, node: FixtureNode, capabilities = false): Promise<string[]> {
  const submits = await serveNodeScreen(page, [{ id: "surface", title: "surface", updatedAt: 1, nodes: [node] }]);
  if (capabilities) await page.route("**/api/capabilities/models", (route) => route.fulfill({ json: buildServerModelCapabilities(5) }));
  await page.route("**/generated/fixture.png", (route) => route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="slategray"/></svg>' }));
  await page.goto("/#node");
  await expect(page.locator(".image-node")).toHaveCount(1);
  return submits;
}

test("a finished node has one main action, a Branch menu and a node menu, and no loose delete or derive buttons", async ({ page }) => {
  const submits = await openNode(page, READY);
  const footer = page.locator(".image-node__footer");
  await expect(footer.getByRole("button", { name: "현재 노드 이미지를 제자리에서 다시 생성", exact: true })).toBeVisible();
  await expect(footer.getByRole("button", { name: "분기", exact: true })).toBeVisible();
  await expect(footer.getByRole("button", { name: "노드 메뉴", exact: true })).toBeVisible();
  for (const name of ["삭제", "자식 노드 추가", "새 브랜치 루트로 복제", "같은 부모 아래 새 변형 노드를 생성"]) {
    await expect(footer.getByRole("button", { name, exact: true }), `${name} is a menu item`).toHaveCount(0);
  }
  await expect(footer.locator(".image-node__status .ui-status-mark")).toHaveAttribute("data-tone", "done");
  expect(submits).toEqual([]);
});

test("the Branch menu lists the ways to derive from a result, closes on Escape and gives focus back to its button", async ({ page }) => {
  await openNode(page, READY);
  const trigger = () => page.locator(".image-node__footer").getByRole("button", { name: "분기", exact: true });
  await trigger().click();
  const menu = page.getByRole("menu", { name: "분기" });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem")).toHaveCount(3);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(trigger()).toBeFocused();
});

test("a child made from the Branch menu is a second node, and an arrow key inside the menu does not move the node", async ({ page }) => {
  await openNode(page, READY);
  const node = page.locator('.react-flow__node[data-id="ready"]');
  await node.click();
  const before = await node.boundingBox();
  await page.locator(".image-node__footer").getByRole("button", { name: "분기", exact: true }).click();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  expect(await node.boundingBox(), "the node stays where it is").toEqual(before);
  await page.getByRole("menuitem", { name: "자식 노드 추가", exact: true }).click();
  await expect(page.locator(".image-node")).toHaveCount(2);
});

test("deleting from the node menu shows an undo toast that brings the node back", async ({ page }) => {
  await openNode(page, READY);
  await page.locator(".image-node__footer").getByRole("button", { name: "노드 메뉴", exact: true }).click();
  await page.getByRole("menuitem", { name: "삭제", exact: true }).click();
  await expect(page.locator(".image-node")).toHaveCount(0);
  const toast = page.locator(".toast").filter({ hasText: "노드 1개를 지웠습니다." });
  await expect(toast).toBeVisible();
  await toast.getByRole("button", { name: "되돌리기", exact: true }).click();
  await expect(page.locator(".image-node")).toHaveCount(1);
  await expect(page.locator(".toast").filter({ hasText: "노드 1개를 지웠습니다." })).toHaveCount(0);
});

test("a node that needs a sign-in says so with its icon and words and offers 'Connect account', which opens the settings' connections", async ({ page }) => {
  await openNode(page, AUTH);
  const mark = page.locator(".image-node__status .ui-status-mark");
  await expect(mark).toHaveAttribute("data-tone", "error");
  await expect(mark.locator(".ui-status-mark__icon")).toBeVisible();
  const connect = page.locator(".image-node__footer").getByRole("button", { name: "계정 연결하기", exact: true });
  await expect(connect).toBeVisible();
  await connect.click();
  await expect(page).toHaveURL(/#settings/);
});

test("the heading says who pays: a credit lane is 'Credits', the user's own account is 'My account'", async ({ page }) => {
  await openNode(page, { id: "credit", x: 200, y: 120, data: { provider: "fal", model: "fal-ai/flux/dev", prompt: "credits", status: "empty" } }, true);
  await expect(page.getByTestId("node-billing-badge")).toHaveAttribute("data-billing", "credits");
  await expect(page.getByTestId("node-billing-badge")).toContainText("크레딧");
  await expect(page.locator(".image-node")).not.toContainText(/\dcr\b/);
});

test("the heading says 'My account' for a node on the user's own account", async ({ page }) => {
  await openNode(page, READY, true);
  await expect(page.getByTestId("node-billing-badge")).toHaveAttribute("data-billing", "account");
  await expect(page.getByTestId("node-billing-badge")).toContainText("내 계정");
});

/** Every probe of the shard that is measured on `which` at this width, on a page that shows that node. */
async function expectProbes(page: Page, which: "ready" | "empty", width: number): Promise<void> {
  await openNode(page, which === "ready" ? READY : EMPTY, true);
  for (const probe of B7b.filter((one: NodeProbe) => one.node === which && (one.viewport ?? DESKTOP_VIEWPORT).width === width)) {
    const measured = await measureAll(page, probe);
    expect(measured.length, `${probe.id} is on the node`).toBeGreaterThan(0);
    for (const one of measured) {
      if (probe.height !== undefined) expect(one.height, `${probe.id} height`).toBe(probe.height);
      if (probe.width !== undefined) expect(one.width, `${probe.id} width`).toBe(probe.width);
      if (probe.radius !== undefined) expect(one.radius, `${probe.id} radius`).toBe(probe.radius);
      if (probe.astryx !== undefined) expect(one.astryx, `${probe.id} drawn by astryx`).toBe(probe.astryx);
    }
  }
}

test("form-language (B7b): the finished node's buttons are 28px with the control corner and astryx's", async ({ page }) => {
  await expectProbes(page, "ready", DESKTOP_VIEWPORT.width);
});

test("form-language (B7b): the empty node's Generate is the same small astryx button", async ({ page }) => {
  await expectProbes(page, "empty", DESKTOP_VIEWPORT.width);
});

test("form-language (B7b): on a phone the footer's buttons are 44px", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await expectProbes(page, "ready", 375);
});
