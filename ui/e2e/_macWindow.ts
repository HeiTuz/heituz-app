import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";

/**
 * The macOS window, drawn in a browser. The app turns its macOS look on from one place (`isMacDesktop`: the desktop shell's preload hands the page
 * `window.imggen2Desktop.platform`), so an init script with that one field puts the page in the same mode (.app--macos, the strip's inset for the
 * traffic lights). The lights themselves are painted by the window, so they are a rectangle here: the position the window pins (desktop/lib/windows.mjs)
 * and the size macOS gives the cluster (three 12pt lights and two 8pt gaps, 14pt high). `withUpdate` adds an update to the bridge so the strip draws its
 * update button too, which is what widens it.
 */
const windows = readFileSync(fileURLToPath(new URL("../../desktop/lib/windows.mjs", import.meta.url)), "utf8");
const position = /TRAFFIC_LIGHT_POSITION = \{ x: (\d+), y: (\d+) \}/.exec(windows);
if (!position) throw new Error("desktop/lib/windows.mjs no longer pins TRAFFIC_LIGHT_POSITION as a literal");
export const LIGHTS = { x: Number(position[1]), y: Number(position[2]), w: 52, h: 14 };

export async function asMacWindow(page: Page, options: { withUpdate?: boolean; platform?: "darwin" | "win32" } = {}): Promise<void> {
  await page.addInitScript(({ withUpdate, platform }) => {
    const bridge: Record<string, unknown> = { platform };
    if (withUpdate) {
      bridge.getUpdateState = async () => ({ active: true, currentVersion: "1.0.0", phase: "available", availableVersion: "1.0.1", progress: null, error: null, updatedTo: null, checkedAt: null });
      bridge.onUpdateState = () => () => {};
    }
    (window as unknown as { imggen2Desktop: unknown }).imggen2Desktop = bridge;
  }, { withUpdate: options.withUpdate === true, platform: options.platform ?? "darwin" });
}

/** Two frames after the page has been resized or restyled: what the page measures and redraws for itself (a media query read in script) has been drawn. */
export function afterLayout(page: Page): Promise<void> {
  return page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
}

export interface Clearance {
  /** `.nav-rail` elements on screen (the rail must be one while it is measured). */
  railCount: number;
  railWidth: number;
  /** Where the rail's first item starts, and where the strip's row ends. */
  railFirstTop: number;
  rowBottom: number;
  /** The strip's drag region and its buttons (the toggle, the update button), left and right edges. */
  stripLeft: number;
  stripRight: number;
  buttonsRight: number;
  /** Space between the strip's neighbouring buttons: the strip lays them out 2px apart whatever the screen's strip width is. */
  buttonGaps: number[];
  /** What sits under the lights or a strip button, or an interactive element under the strip's drag region. Empty is the verdict that passes. */
  violations: string[];
}

/** The geometry of the window's top row. Runs in the page. */
function readGeometry(): Omit<Clearance, "violations"> {
  const rails = document.querySelectorAll(".nav-rail:not(.nav-rail--mobile)");
  const rail = rails[0];
  const strip = document.querySelector(".sidebar-top")!.getBoundingClientRect();
  const buttons = [...document.querySelectorAll(".sidebar-top button")].map((button) => button.getBoundingClientRect());
  const first = rail?.querySelector("button, a")?.getBoundingClientRect();
  return {
    railCount: rails.length,
    railWidth: rail?.getBoundingClientRect().width ?? -1,
    // Where the first item rests: a rail taller than its window scrolls, and a scrolled rail is the person's doing, not the layout's.
    railFirstTop: (first?.top ?? -1) + (rail?.scrollTop ?? 0),
    rowBottom: strip.bottom,
    stripLeft: strip.left,
    stripRight: strip.right,
    buttonsRight: Math.max(...buttons.map((button) => button.right)),
    buttonGaps: buttons.slice(1).map((button, index) => button.left - buttons[index].right),
  };
}

/**
 * Every drawn thing of the screen against the lights and the strip's buttons. Runs in the page; `lights` is null where the window paints none (Windows).
 * Content is what is drawn or pressed: an element with text of its own, an image, a canvas, a button or a link. It counts only where it is on top
 * at the overlap (a button scrolled out of its list is not). The workflow canvas's panned layer is the screen's floor, not a head, and is left out.
 */
function readViolations(lights: { x: number; y: number; w: number; h: number } | null): string[] {
  type Box = { x0: number; y0: number; x1: number; y1: number };
  const box = (element: Element): Box => { const b = element.getBoundingClientRect(); return { x0: b.left, y0: b.top, x1: b.right, y1: b.bottom }; };
  const cut = (a: Box, b: Box): Box | null => {
    const c = { x0: Math.max(a.x0, b.x0), y0: Math.max(a.y0, b.y0), x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1) };
    return c.x1 - c.x0 > 0.5 && c.y1 - c.y0 > 0.5 ? c : null;
  };
  const zoom = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--chrome-zoom")) || 1;
  const strip = box(document.querySelector(".sidebar-top")!);
  const buttons = [...document.querySelectorAll(".sidebar-top button")].map((button) => ({ name: `the strip's ${button.getAttribute("aria-label") ?? "button"}`, at: box(button) }));
  const drawn = [...(lights ? [{ name: "the traffic lights", at: { x0: lights.x / zoom, y0: lights.y / zoom, x1: (lights.x + lights.w) / zoom, y1: (lights.y + lights.h) / zoom } }] : []), ...buttons];
  const interactive = "button, a[href], input, select, textarea, summary, [role=button], [role=tab], [role=menuitem], [role=switch]";
  const violations: string[] = [];
  for (const element of document.querySelectorAll(".app *")) {
    if (element.closest(".nav-rail, .sidebar-top, .panel-top, .react-flow__viewport")) continue;
    const style = getComputedStyle(element);
    if (style.visibility === "hidden" || style.display === "none") continue;
    const press = element.matches(interactive);
    const own = [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && (node.textContent ?? "").trim() !== "");
    if (!press && !own && !element.matches("img, svg, canvas, video")) continue;
    const at = box(element);
    for (const other of [...drawn, ...(press ? [{ name: "the strip's drag region", at: strip }] : [])]) {
      const overlap = cut(at, other.at);
      if (!overlap) continue;
      // On top at the overlap: the element or something inside it is the first thing the point hits (a list scrolled under a sticky head is not).
      // The strip's own buttons are above the screen by design, so they are looked through.
      const top = document.elementsFromPoint((overlap.x0 + overlap.x1) / 2, (overlap.y0 + overlap.y1) / 2).find((hit) => !hit.closest(".sidebar-top"));
      if (!top || !element.contains(top)) continue;
      const text = (element.textContent ?? "").trim().slice(0, 24);
      violations.push(`${element.tagName.toLowerCase()}.${String(element.getAttribute("class") ?? "").split(" ")[0]} "${text}" [${[at.x0, at.y0, at.x1, at.y1].map(Math.round)}] is under ${other.name}`);
    }
  }
  return violations;
}

/** Reads the geometry of the window's top row and every drawn thing of the screen against it (`lights` false: no traffic lights, as on Windows). */
export async function measureClearance(page: Page, lights = true): Promise<Clearance> {
  return { ...(await page.evaluate(readGeometry)), violations: await page.evaluate(readViolations, lights ? LIGHTS : null) };
}

/**
 * Where the head of the screen is: every drawn or pressed element in the top 120px outside the rail and the strip, as class and rounded box,
 * read twice in one script, with the macOS class on and with it off. One script, so nothing the page measures and redraws for itself (a screen
 * that reads its own width) can move between the two reads; the class goes back on before the script ends. With the rail open the strip is
 * inside the rail, so the two lists must be the same.
 */
export function headWithAndWithoutMacClass(page: Page): Promise<{ inWindow: string[]; inBrowser: string[] }> {
  return page.evaluate(() => {
    const read = (): string[] => {
      const out: string[] = [];
      for (const element of document.querySelectorAll(".app *")) {
        if (element.closest(".nav-rail, .sidebar-top, .panel-top, .react-flow__viewport")) continue;
        const style = getComputedStyle(element);
        if (style.visibility === "hidden" || style.display === "none") continue;
        const own = [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && (node.textContent ?? "").trim() !== "");
        if (!own && !element.matches("button, a[href], input, select, textarea, img, svg, canvas, video")) continue;
        const b = element.getBoundingClientRect();
        if (b.width < 1 || b.height < 1 || b.top > 120 || b.bottom < 0) continue;
        out.push(`${element.tagName.toLowerCase()}.${String(element.getAttribute("class") ?? "").split(" ")[0]} ${[b.left, b.top, b.width, b.height].map(Math.round)}`);
      }
      return out;
    };
    const app = document.querySelector(".app")!;
    const inWindow = read();
    app.classList.remove("app--macos");
    const inBrowser = read();
    app.classList.add("app--macos");
    return { inWindow, inBrowser };
  });
}
