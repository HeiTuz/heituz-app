import type { Page } from "@playwright/test";
import type { AssetItem } from "../src/store/storeDomainTypes";

/** Keep each test's real POSTed photos visible; offline preview rejects DELETE, so only that success response is faked. */
export async function installStylesAssets(page: Page): Promise<void> {
  // A style runs on the user's own account, and the screen offers "connect an account" in the button's place while that account is not connected
  // (flow-styles-guard.spec.ts): these specs are about the run, so the account answers "ready" unless a spec routes its own answer after this call.
  await page.route("**/api/oauth/status", (route) => route.fulfill({ json: { status: "ready" } }));
  const assets: AssetItem[] = [];
  await page.route("**/api/assets*", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === "/api/assets" && request.method() === "GET" && url.searchParams.get("tag") === "my-photo") {
      return route.fulfill({ json: { assets, nextCursor: null } });
    }
    if (url.pathname === "/api/assets" && request.method() === "POST") {
      const body = request.postDataJSON() as { tags?: string[] };
      if (!body.tags?.includes("my-photo")) return route.continue();
      return route.fetch().then(async (response) => {
        if (response.ok()) {
          const result = await response.json() as { asset: AssetItem };
          assets.push(result.asset);
        }
        await route.fulfill({ response });
      });
    }
    return route.continue();
  });
  await page.route("**/api/assets/*", (route) => {
    const request = route.request();
    if (request.method() !== "DELETE") return route.continue();
    const id = decodeURIComponent(new URL(request.url()).pathname.slice("/api/assets/".length));
    const index = assets.findIndex((asset) => asset.id === id);
    if (index < 0) return route.continue();
    assets.splice(index, 1);
    return route.fulfill({ json: { ok: true } });
  });
}
