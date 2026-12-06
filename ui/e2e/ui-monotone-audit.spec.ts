import { expect, test, type Page } from "@playwright/test";
import { fixture, TALK } from "./_agentFixture";
import { RECENT_SESSION, serveNodeScreen } from "./_studioNodeHarness";
import { prepareFlowPage, serveCreditPlan, serveImageAccounts } from "./fixtures/flow";
import { serveLibraryResults } from "./libraryFixture";
import { chromaticPaint, printable, SIZES, THEMES, themeFromAddress } from "./_monotone";

/**
 * The runtime half of the monochrome contract, on the nine screens: at 1280 and 375 pixels, in both themes, no element paints a chromatic
 * colour (see _monotone.ts for what is read and what is skipped). The dialogs are in ui-monotone-audit-dialogs.spec.ts; a spec file gets
 * one preview server and the server answers 600 requests per client per minute, so the two halves are two files.
 * Offline preview only: nothing is generated, nobody signs in.
 */

test.use({ reducedMotion: "reduce" });

type Screen = { id: string; hash: string; ready: string; prepare: (page: Page) => Promise<void> };

const plain = async (page: Page): Promise<void> => {
  await prepareFlowPage(page);
  await serveImageAccounts(page, "chatgpt");
  await serveCreditPlan(page, "signedOut");
};
const withLibrary = (count: number) => async (page: Page): Promise<void> => { await plain(page); await serveLibraryResults(page, count, { sessionSize: 4 }); };

const SCREENS: readonly Screen[] = [
  { id: "home", hash: "#home", ready: ".home-workspace", prepare: plain },
  { id: "create", hash: "#create", ready: ".create-workspace", prepare: plain },
  { id: "node", hash: "#node", ready: ".node-canvas .react-flow__node", prepare: async (page) => { await prepareFlowPage(page); await serveNodeScreen(page, [RECENT_SESSION]); } },
  { id: "agent", hash: "#agent", ready: ".agent-chat", prepare: async (page) => { await themeFromAddress(page); await fixture(page, "ready", TALK); } },
  { id: "library", hash: "#library", ready: ".library", prepare: withLibrary(12) },
  { id: "asset-gen", hash: "#asset-gen", ready: ".assetgen-results", prepare: plain },
  { id: "photo-edit", hash: "#photo-edit", ready: ".photo-edit", prepare: withLibrary(6) },
  { id: "styles", hash: "#styles", ready: ".styles-studio", prepare: plain },
  { id: "settings", hash: "#settings", ready: ".settings-workspace", prepare: plain },
];

for (const screen of SCREENS) {
  test(`${screen.id}: nothing it paints is chromatic, at both widths in both themes`, async ({ page }) => {
    if (screen.id !== "agent") await themeFromAddress(page);
    await screen.prepare(page);
    const found: string[] = [];
    for (const theme of THEMES) {
      for (const size of SIZES) {
        await page.setViewportSize(size);
        await page.goto(`/?mode=${theme}${screen.hash}`);
        await expect(page.locator(screen.ready).first()).toBeVisible();
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        found.push(...printable(await chromaticPaint(page)).map((line) => `[${theme} ${size.width}] ${line}`));
      }
    }
    expect(found, "chromatic paint on the screen").toEqual([]);
  });
}

test("the audit itself sees a plain colour, a colour-mix, a gradient, a border, a shadow, an SVG fill, a pseudo-element and a native control, and skips the exempt ones", async ({ page }) => {
  await themeFromAddress(page);
  await plain(page);
  await page.goto("/?mode=dark#home");
  await expect(page.locator(".home-workspace").first()).toBeVisible();
  await page.evaluate(() => {
    const style = document.createElement("style");
    style.textContent = `
      .probe-a { background: rgb(200, 30, 30); }
      .probe-b { background: color-mix(in oklab, #4a9eff 50%, #777); }
      .probe-c { background-image: linear-gradient(#777, rgb(10, 120, 60)); }
      .probe-d { border: 2px solid rgb(30, 60, 200); }
      .probe-e { box-shadow: 0 0 4px rgb(220, 160, 0); }
      .probe-f::before { content: "x"; color: rgb(180, 0, 180); }
      .probe-g { color: #333; background: #777; border: 1px solid #999; }
    `;
    document.head.append(style);
    const html = (id: string, tag = "div") => { const el = document.createElement(tag); el.className = `probe-${id}`; el.textContent = "p"; el.style.width = "20px"; el.style.height = "20px"; document.body.append(el); return el; };
    for (const id of ["a", "b", "c", "d", "e", "f", "g"]) html(id);
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.innerHTML = '<rect width="4" height="4" fill="rgb(0, 160, 60)" />';
    document.body.append(svg);
    const box = document.createElement("input"); box.type = "checkbox"; box.style.accentColor = "rgb(20, 80, 200)"; document.body.append(box);
    const exempt = html("a"); exempt.setAttribute("data-functional-color", ""); exempt.style.background = "rgb(1, 200, 1)";
    const image = document.createElement("canvas"); image.style.background = "rgb(250, 0, 0)"; document.body.append(image);
  });
  const lines = printable(await chromaticPaint(page)).join("\n");
  for (const needle of ["background-color rgb(200, 30, 30)", "background-image", "border-top-color rgb(30, 60, 200)", "box-shadow", "color rgb(180, 0, 180)", "fill rgb(0, 160, 60)", "accent-color rgb(20, 80, 200)"]) expect(lines).toContain(needle);
  expect(lines).toMatch(/background-color (color\(srgb|oklab|rgb)/); // the colour-mix, however the engine writes it back
  expect(lines).not.toContain("rgb(1, 200, 1)");
  expect(lines).not.toContain("rgb(250, 0, 0)");
  expect(lines).not.toContain("probe-g");
});
