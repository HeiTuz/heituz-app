import { expect, test, type Locator, type Page } from "@playwright/test";
import { buildServerModelCapabilities } from "../../lib/modelCapabilities";
import { prepareFlowPage, serveCreditPlan, serveImageAccounts } from "./fixtures/flow";

/**
 * The create form before anything has been made (plan v2 F12, flow brief 2.3). With no result yet, what a person can use in the form is four things: the
 * model, the prompt, attaching a picture and the generate slot. Everything else is behind "More". Where the user's own account is what pays and none is
 * connected, the generate slot holds one step, "connect an account", and the form sends nothing. Every request is answered by a fixture and a real
 * generation is never sent: the specs count the POSTs that would have started one.
 */

type Slot = "model" | "prompt" | "attach" | "generate" | "other";

const CONTROLS = 'button, a[href], input:not([type="hidden"]), textarea, select, [role="button"], [role="combobox"], [role="switch"], [role="checkbox"], [tabindex]:not([tabindex="-1"])';

/** Which of the four things a control of the form belongs to. The model area may hold more than one control (a lane and a model); the others hold one. */
async function slotOf(control: Locator): Promise<Slot> {
  return control.evaluate((element): Slot => {
    if (element.closest("section[aria-labelledby=form-model]")) return "model";
    if (element.matches("textarea.composer__textarea")) return "prompt";
    if (element.matches(".composer__toolbar .composer__tool") && element.closest(".composer__toolbar")?.querySelectorAll(".composer__tool").length === 1) return "attach";
    if (element.matches(".generate-btn")) return "generate";
    return "other";
  });
}

/** The visible controls of the form that are not folded away. A help (i) explains and does nothing, so it is not counted. */
async function visibleControls(page: Page): Promise<Array<{ slot: Slot; name: string }>> {
  const found: Array<{ slot: Slot; name: string }> = [];
  for (const control of await page.locator("#create-inputs").locator(CONTROLS).all()) {
    if (!await control.isVisible()) continue;
    if (await control.evaluate((element) => Boolean(element.closest(".ui-info-tip, .info-tip")))) continue;
    // The "More" disclosure is the fold itself: it opens the rest, it is not one of the form's controls.
    if (await control.evaluate((element) => element.parentElement?.classList.contains("create-workspace__more") && element.hasAttribute("aria-expanded"))) continue;
    found.push({ slot: await slotOf(control), name: (await control.evaluate((element) => element.getAttribute("aria-label") ?? element.textContent ?? "")).trim() });
  }
  return found;
}

/** Every request that would start a generation: a run, a classic generate, an MPW preparation. The form must send none of them by being looked at. */
function watchGenerationPosts(page: Page): string[] {
  const posts: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && /\/api\/(generate|runs|mpw\/prepare|edit)(?:$|[/?])/.test(request.url())) posts.push(request.url());
  });
  return posts;
}

test.beforeEach(async ({ page }) => {
  await prepareFlowPage(page);
  await serveCreditPlan(page, "unavailable");
  // The model list says who pays for each model: the user's own account is what the default lane bills, and that is what the generate slot waits on.
  await page.route("**/api/capabilities/models", (route) => route.fulfill({ json: buildServerModelCapabilities(12) }));
});

test("F12: connected and nothing made yet, the form shows the model, the prompt, attach and generate, and folds the rest", async ({ page }) => {
  await serveImageAccounts(page, "chatgpt");
  const posts = watchGenerationPosts(page);
  await page.goto("/#create");
  await expect(page.locator("#create-inputs")).toBeVisible();
  await expect(page.getByRole("button", { name: "생성", exact: true })).toBeVisible();

  const controls = await visibleControls(page);
  const slots = new Set(controls.map((control) => control.slot));
  expect(controls.filter((control) => control.slot === "other"), "nothing but the four is in view").toEqual([]);
  expect([...slots].sort()).toEqual(["attach", "generate", "model", "prompt"]);
  expect(controls.filter((control) => control.slot !== "model").length, "the prompt, attach and generate are one control each").toBe(3);

  // The fold is closed, and what is in it is not in view; opening it brings the rest of the form back.
  const more = page.getByRole("button", { name: "더 보기", exact: true });
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("switch", { name: /다듬기/ })).toBeHidden();
  await more.click();
  await expect(more).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("switch", { name: /다듬기/ })).toBeVisible();
  expect(posts, "looking at the form sends nothing").toEqual([]);
});

test("F12: not connected, the generate slot holds one 'connect an account' step and the form still shows four things", async ({ page }) => {
  await serveImageAccounts(page, "none");
  const posts = watchGenerationPosts(page);
  await page.goto("/#create");
  await expect(page.locator("#create-inputs")).toBeVisible();
  const connect = page.locator("#create-inputs .generate-btn");
  await expect(connect).toHaveText("계정 연결");
  await expect(page.locator("#create-inputs").getByRole("button", { name: "계정 연결", exact: true })).toHaveCount(1);

  const controls = await visibleControls(page);
  expect(controls.filter((control) => control.slot === "other"), "nothing but the four is in view").toEqual([]);
  expect(new Set(controls.map((control) => control.slot)).size).toBeLessThanOrEqual(4);
  expect(controls.filter((control) => control.slot === "generate").map((control) => control.name)).toEqual(["계정 연결"]);
  // The step opens the account settings and starts nothing.
  await connect.click();
  await expect(page.locator(".settings-workspace")).toBeVisible();
  expect(posts, "connecting is not generating").toEqual([]);
});

test("a status that cannot be read is told apart from 'checking': 'could not check' and a way to ask again, no generate", async ({ page }) => {
  await serveImageAccounts(page, "none");
  let reads = 0;
  await page.route("**/api/keys/status", (route) => { reads += 1; return route.fulfill({ status: 500, json: { error: "unreadable" } }); });
  const posts = watchGenerationPosts(page);
  await page.goto("/#create");
  const slot = page.locator("#create-inputs .generate-btn");
  await expect(slot).toHaveText("확인 못 함");
  await expect(slot).toBeDisabled();
  const asked = reads;
  await page.locator("#create-inputs").getByRole("button", { name: "다시 확인", exact: true }).click();
  await expect.poll(() => reads).toBeGreaterThan(asked);
  expect(posts).toEqual([]);
});

test("the cost line stays beside the generate slot in the first run: an amount is never folded away", async ({ page }) => {
  await serveImageAccounts(page, "chatgpt");
  await page.goto("/#create");
  await expect(page.locator("#create-inputs .cost-line")).toBeVisible();
  await expect(page.locator("#create-inputs .generate-btn")).toBeVisible();
});

test("the head names the screen like the rail, and 'move to workflow' is off with its reason in words beside it", async ({ page }) => {
  await serveImageAccounts(page, "chatgpt");
  await page.goto("/#create");
  await expect(page.getByRole("heading", { level: 1, name: "만들기", exact: true })).toBeVisible();
  await expect(page.locator(".form-template"), "the template's name is a development aid").toHaveCount(0);
  const move = page.getByRole("button", { name: "워크플로로 옮기기", exact: true });
  await expect(move).toBeEnabled();
  await expect(page.locator("#create-workflow-reason")).toHaveCount(0);
  // The storyboard is something the workflow's template does not carry: the button is off and says so, in words, linked to its reason.
  await page.getByRole("button", { name: "더 보기", exact: true }).click();
  const storyboard = page.getByRole("button", { name: "스토리보드", exact: true });
  await storyboard.click();
  await expect(move).toBeDisabled();
  await expect(page.locator("#create-workflow-reason")).toContainText("스토리보드");
  await expect(move).toHaveAttribute("aria-describedby", "create-workflow-reason");
  await storyboard.click();
  await expect(move).toBeEnabled();
  await expect(page.locator("#create-workflow-reason")).toHaveCount(0);
});
