import { test, expect, type Page } from "@playwright/test";

// The html theme marker is written by two owners: the app (useTheme, index.html) and astryx's root Theme (data-theme and
// data-astryx-theme). They must agree, and astryx's Theme clears both attributes when it unmounts, so it must never unmount:
// not on sign-in <-> app switches and not on light/dark/system switches.

test.beforeEach(async ({ page }) => {
  const origin = new URL(test.info().project.use.baseURL as string).origin;
  await page.route("**/*", (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.addInitScript(() => {
    localStorage.setItem("imggen2.locale", "ko");
    localStorage.setItem("imggen2.onboardingDismissed", "1");
    localStorage.setItem("imggen2.workSettingsSeen.v1", "1");
    // Two observers, because they see different things. The mutation log lists every change of the two marker attributes but reads the value
    // when its callback runs, so an attribute astryx removes and sets again inside one React commit (its root Theme does that on every
    // mode change, in layout effects) shows as a change that ends with a value: it is not a missing marker. What the user can see is
    // what a frame paints, so a per-frame sampler records any painted frame on which data-theme (the app's own marker) is missing
    // once it has been seen. That is the invariant: no painted frame without the marker.
    const w = window as unknown as { __markerLog: Array<{ attr: string; value: string | null }>; __missingFrames: number[] };
    w.__markerLog = [];
    w.__missingFrames = [];
    new MutationObserver((records) => {
      for (const record of records) {
        const attr = record.attributeName ?? "";
        w.__markerLog.push({ attr, value: document.documentElement.getAttribute(attr) });
      }
    }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-astryx-theme"] });
    let seen = false;
    const sample = (time: number) => {
      const present = document.documentElement.getAttribute("data-theme") !== null;
      if (present) seen = true;
      else if (seen) w.__missingFrames.push(time);
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
});

const marker = (page: Page) => page.evaluate(() => ({
  theme: document.documentElement.getAttribute("data-theme"),
  astryx: document.documentElement.getAttribute("data-astryx-theme"),
}));
const cleared = (page: Page) => page.evaluate(() => {
  const w = window as unknown as { __markerLog: Array<{ attr: string; value: string | null }>; __missingFrames: number[] };
  return { settledAbsent: w.__markerLog.filter((entry) => entry.value === null), paintedWithoutMarker: w.__missingFrames };
});
const NEVER_CLEARED = { settledAbsent: [], paintedWithoutMarker: [] };

test("light, dark and system keep one marker on html and astryx never clears it", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/#settings");
  await expect(page.locator(".settings-workspace").first()).toBeVisible();
  const theme = page.getByRole("combobox", { name: "테마", exact: true });
  await expect.poll(async () => (await marker(page)).astryx).toBe("imggen2");

  for (const mode of ["dark", "light", "system"] as const) {
    await theme.selectOption(mode);
    await expect.poll(async () => (await marker(page)).theme).toBe(mode === "system" ? "light" : mode);
  }
  // system follows the operating system's scheme while it stays selected
  await page.emulateMedia({ colorScheme: "dark" });
  await expect.poll(async () => (await marker(page)).theme).toBe("dark");
  await page.emulateMedia({ colorScheme: "light" });
  await expect.poll(async () => (await marker(page)).theme).toBe("light");
  expect((await marker(page)).astryx).toBe("imggen2");
  expect(await cleared(page)).toEqual(NEVER_CLEARED);
});

for (const stored of ["light", "dark"] as const) {
  test(`a stored ${stored} theme is on html from the first paint and the astryx theme agrees once the app is up`, async ({ page }) => {
    await page.addInitScript((mode) => localStorage.setItem("imggen2.themeMode", mode), stored);
    await page.goto("/#home");
    await expect(page.locator(".home-workspace").first()).toBeVisible();
    await expect.poll(async () => (await marker(page)).astryx).toBe("imggen2");
    expect((await marker(page)).theme).toBe(stored);
    expect(await cleared(page)).toEqual(NEVER_CLEARED);
  });
}

test("signing in and being signed out again never clears the marker, and the sign-in screen carries no astryx theme", async ({ page }) => {
  let authenticated = false;
  await page.route("**/api/auth/lan/session", async (route) => {
    const method = route.request().method();
    if (method === "POST") { authenticated = true; return route.fulfill({ status: 204 }); }
    if (method === "DELETE") { authenticated = false; return route.fulfill({ status: 204 }); }
    return route.fulfill({ json: { mode: "lan", authenticated, expiresAt: Date.now() + 3_600_000 } });
  });
  await page.goto("/");
  const token = page.locator("#lan-token");
  await expect(token).toBeVisible();
  // first sign-in: no astryx code has been loaded, the app's own marker is already there
  expect(await marker(page)).toEqual({ theme: "light", astryx: null });

  await token.fill("local-test-token");
  await page.getByRole("button", { name: /연결|Connect/ }).first().click();
  await expect(page.locator(".home-workspace, .create-workspace, .nav-rail").first()).toBeVisible();
  await expect.poll(async () => (await marker(page)).astryx).toBe("imggen2");
  expect((await marker(page)).theme).toBe("light");

  // the session ends: the sign-in screen comes back over the same mounted astryx theme
  authenticated = false;
  await page.evaluate(() => window.dispatchEvent(new Event("imggen2.lan-auth-required")));
  await expect(page.locator("#lan-token")).toBeVisible();
  expect(await marker(page)).toEqual({ theme: "light", astryx: "imggen2" });
  expect(await cleared(page)).toEqual(NEVER_CLEARED);
});
