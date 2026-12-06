import { test, expect } from "@playwright/test";
import { E2E_ORIGIN } from "../../_origin";
import { DESKTOP_VIEWPORT, installDesktopBridge, measureAll, type FormLanguageProbe } from "./_probe";

export type Shards = ReadonlyArray<readonly [string, readonly FormLanguageProbe[]]>;

/**
 * Registers the form-language tests (plan v2 V1, V2) of the shards a spec file lists: each opens the screen on the offline preview, finds the control
 * that is on the screen and checks the values it has there. A probe that finds nothing fails: a probe that matches no element on its screen says nothing.
 * The shards are spread over spec files because the runner starts one preview server per spec file and its API budget is 600 requests a minute: a screen
 * load makes about twenty, so one file holds about thirty probes before the later ones are answered with 429 and find nothing.
 */
export function registerFormLanguageShards(shards: Shards): void {
  test.beforeEach(async ({ page }) => {
    await page.route("**/*", (route) => (new URL(route.request().url()).origin === new URL(E2E_ORIGIN).origin ? route.continue() : route.abort()));
    await page.addInitScript(() => {
      localStorage.setItem("imggen2.locale", "ko");
      localStorage.setItem("imggen2.onboardingDismissed", "1");
      localStorage.setItem("imggen2.workSettingsSeen.v1", "1");
    });
  });

  for (const [bundle, probes] of shards) {
    for (const probe of probes) {
      test(`${bundle} probe ${probe.id}`, async ({ page }) => {
        if (probe.desktopBridge) await installDesktopBridge(page);
        await page.setViewportSize(probe.viewport ?? DESKTOP_VIEWPORT);
        await page.goto(`/${probe.hash}`);
        await expect(page.locator(probe.selector).first(), `${probe.selector} is on the ${probe.hash} screen`).toBeVisible();
        const measured = await measureAll(page, probe);
        expect(measured.length, "matches").toBeGreaterThan(0);
        for (const [at, one] of measured.entries()) {
          const where = `match ${at + 1} of ${measured.length}`;
          if (probe.height !== undefined) expect(one.height, `${where} height`).toBe(probe.height);
          if (probe.width !== undefined) expect(one.width, `${where} width`).toBe(probe.width);
          if (probe.radius !== undefined) expect(one.radius, `${where} radius`).toBe(probe.radius);
          if (probe.borderWidth !== undefined) expect(one.borderWidth, `${where} border width`).toBe(probe.borderWidth);
          if (probe.astryx !== undefined) expect(one.astryx, `${where} drawn by an astryx component`).toBe(probe.astryx);
        }
      });
    }
  }
}
