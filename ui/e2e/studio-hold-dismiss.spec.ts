import { expect, test, type Page } from "@playwright/test";
import type { HoldDismissMember, HoldDismissRequest } from "../../shared/run/holdDismissal";
import type { ClassicHoldView } from "../src/lib/api-runs";
import { E2E_ORIGIN } from "./_origin";

const origin = E2E_ORIGIN;
const decisionId = "hdd_fixture";
const requests: readonly ClassicHoldView[] = [
  {
    attemptId: "att_unavailable", runId: "run_1", requestId: "req_1", intentKey: "intent_1",
    prompt: "오래된 사진", provider: "grok", model: "grok-imagine", createdAt: 1_700_000_000_000,
    state: "unknown", stage: null, surface: "generate", sessionId: null, reason: null,
    reasonCode: "GROK_UPSTREAM_ERROR", reconcilable: false, billing: "subscription",
  },
  {
    attemptId: "att_lookup", runId: "run_2", requestId: "req_2", intentKey: "intent_2",
    prompt: "숲속의 고양이", provider: "kie", model: "seedream", createdAt: 1_700_000_000_001,
    state: "unknown", stage: null, surface: "generate", sessionId: null, reason: null,
    reasonCode: null, reconcilable: true, billing: "credits",
  },
];

async function stubHolds(page: Page) {
  const hidden = new Set<string>();
  const previews: string[][] = [];
  const writes: HoldDismissRequest[] = [];
  const restores: string[] = [];
  await page.route("**/api/runs/holds", (route) => route.fulfill({
    json: { holds: requests.filter(({ attemptId }) => !hidden.has(attemptId)) },
  }));
  await page.route("**/api/runs/holds/dismiss", (route) => {
    const body: HoldDismissRequest = route.request().postDataJSON();
    if (body.dryRun) {
      previews.push(body.attemptIds);
      const closure = requests.filter(({ attemptId }) => body.attemptIds.includes(attemptId))
        .map((hold): HoldDismissMember => ({ ...hold, billing: hold.billing ?? "unknown", role: "named", source: "direct" }));
      return route.fulfill({ json: { dryRun: true, closure, busy: [], settled: [], alreadyDismissed: [], otherHoldsOfIntent: 0 } });
    }
    writes.push(body);
    for (const id of body.attemptIds) hidden.add(id);
    return route.fulfill({ json: { decisionId, dismissed: body.attemptIds, settled: [], alreadyDismissed: [] } });
  });
  await page.route("**/api/runs/holds/restore", (route) => {
    restores.push(route.request().postDataJSON().decisionId);
    const restored = [...hidden];
    hidden.clear();
    return route.fulfill({ json: { decisionId, restored, holds: restored, alreadyRestored: false } });
  });
  return { previews, writes, restores };
}

test.beforeEach(async ({ page }) => {
  await page.route("**/*", (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.addInitScript(() => {
    localStorage.setItem("imggen2.locale", "ko");
    localStorage.setItem("imggen2.onboardingDismissed", "1");
    localStorage.setItem("imggen2.workSettingsSeen.v1", "1");
  });
  const health = await page.request.get("/api/health");
  expect((await health.json()).offlinePreview).toBe(true);
});

test("행 지우기: 재확인 불가 안내, 기본 취소, 비용 경고와 되돌리기", async ({ page }, testInfo) => {
  const { previews, writes, restores } = await stubHolds(page);
  await page.goto("/#home");
  await page.getByRole("button", { name: /^확인 필요 · 작업/ }).click();
  const sheet = page.getByRole("complementary", { name: "확인이 필요한 작업" });
  const row = sheet.locator(".hold-row").filter({ hasText: "오래된 사진" });
  await expect(row.getByRole("button", { name: "다시 확인", exact: true })).toHaveCount(0);
  await expect(row.getByText(/작업 번호를 주지 않아 앱이 다시 확인할 수 없습니다/)).toBeVisible();
  await expect(row.getByText(/계정의 생성 기록에 이미지가 있는지 확인/)).toBeVisible();
  await expect(sheet.getByRole("button", { name: "다시 확인", exact: true })).toHaveCount(1);

  const remove = row.getByRole("button", { name: "목록에서 지우기" });
  const dialog = page.getByRole("dialog", { name: "확인 필요 목록에서 지울까요?" });
  await remove.click();
  await expect(dialog.getByRole("button", { name: "취소", exact: true })).toBeFocused();
  await expect(dialog.getByRole("listitem").first()).toHaveText(/계정의 사용량이 쓰였을 수 있고, 지워도 돌려받지 않습니다/);
  await expect(dialog.getByText(/확인 없이 새로 생성되어 비용이 한 번 더 들 수 있습니다/)).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("hold-confirm-desktop.png") });
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(row).toBeVisible();
  expect(previews).toEqual([["att_unavailable"]]);
  expect(writes).toEqual([]);

  await remove.click();
  await dialog.getByRole("button", { name: "지우기", exact: true }).click();
  await expect(sheet.getByText("오래된 사진")).toHaveCount(0);
  await expect(sheet.getByText("숲속의 고양이")).toBeVisible();
  expect(writes).toEqual([{ attemptIds: ["att_unavailable"], expectedAttemptIds: ["att_unavailable"], origin: "center" }]);
  const toast = page.getByRole("status").filter({ hasText: "1건을 지웠습니다" });
  await toast.getByRole("button", { name: "되돌리기" }).click();
  await expect(sheet.getByText("오래된 사진")).toBeVisible();
  expect(restores).toEqual([decisionId]);
});

test("모두 지우기: 휴대폰에서 토스트가 열린 시트 위에 10초 동안 표시된다", async ({ page }, testInfo) => {
  const { writes, restores } = await stubHolds(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.install({ time: new Date("2026-11-13T00:00:00Z") });
  await page.goto("/#home");
  await page.getByRole("button", { name: /^더보기/ }).click();
  await page.getByRole("dialog", { name: "더보기" }).getByRole("button", { name: /^확인 필요/ }).click();
  const sheet = page.getByRole("complementary", { name: "확인이 필요한 작업" });
  await sheet.getByRole("button", { name: "모두 지우기" }).click();
  const dialog = page.getByRole("dialog", { name: "확인 필요 2건을 지울까요?" });
  await expect(dialog.getByText(/계정 사용량이나 크레딧이 쓰였을 수 있고/)).toBeVisible();
  await page.clock.pauseAt(new Date("2026-11-13T01:00:00Z"));
  await dialog.getByRole("button", { name: "지우기", exact: true }).press("Enter");
  await expect(sheet.getByText("확인이 필요한 작업이 없습니다")).toBeVisible();
  const ids = ["att_lookup", "att_unavailable"];
  expect(writes).toEqual([{
    attemptIds: expect.arrayContaining(ids), expectedAttemptIds: expect.arrayContaining(ids), origin: "center",
  }]);
  const toast = page.getByRole("status").filter({ hasText: "2건을 지웠습니다" });
  const undo = toast.getByRole("button", { name: "되돌리기" });
  await expect(toast.getByText("10초", { exact: true })).toBeVisible();
  // The phone sheet fills the viewport. A successful hit test proves it does not cover the toast.
  expect(await undo.evaluate((button) => {
    const { x, y, width, height } = button.getBoundingClientRect();
    return button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  })).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("hold-undo-phone.png") });
  await page.clock.runFor(9500);
  await expect(toast.getByText("1초", { exact: true })).toBeVisible();
  await page.clock.runFor(500);
  await expect(toast).toHaveCount(0);
  await expect(sheet).toBeVisible();
  expect(restores).toEqual([]);
});
