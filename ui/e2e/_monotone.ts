import type { Page } from "@playwright/test";

/**
 * The runtime half of the monochrome contract. The static counter (scripts/ui/count-chroma.py) reads source text; this reads what the
 * browser actually paints: every element's computed colours, so an astryx rule body, a user-agent default or a colour-mix result is caught too.
 *
 * Read per element (and its ::before and ::after): text colour (only where text is drawn), background colour, the borders and outline that are
 * drawn, text-decoration, box-shadows, SVG fill and stroke, accent-color, and every colour inside a gradient. A colour is a violation when
 * it is chromatic: sRGB channel spread above 2 (the counter's rule), or, for oklab/oklch, a chroma above 0.004.
 * Skipped: pictures (img, video, canvas, picture, iframe), anything inside [data-functional-color], and the offline-preview banner the test server injects.
 */

export type Violation = { property: string; value: string; count: number; samples: string[] };

/**
 * What the staged page scripts leave on `window.__mono`. Playwright serialises a function it runs in the page, so nothing outside the function
 * is reachable from it; the audit is therefore a few short functions that each add one piece to this object and a last one that uses it.
 */
type Mono = {
  chromatic(colour: string): boolean;
  report(element: Element, pseudo: string, property: string, text: string): void;
  read(element: Element, pseudo: string): void;
  found: Map<string, Violation>;
};
type MonoWindow = { __mono: Mono };

/** Stage 1, runs in the page: `chromatic`, the verdict on one computed colour string. */
function installVerdict(): void {
  const number = (text: string): number => (text.endsWith("%") ? parseFloat(text) / 100 : parseFloat(text));
  const spread = (channels: number[]): number => Math.max(...channels) - Math.min(...channels);
  /** true when the colour is chromatic and not fully transparent. */
  const chromatic = (colour: string): boolean => {
    const match = /^([a-z-]+)\((.*)\)$/i.exec(colour.trim());
    if (!match) return false;
    const fn = match[1]!.toLowerCase();
    const [body, alphaText] = match[2]!.split("/").map((part) => part.trim());
    const alpha = alphaText !== undefined ? number(alphaText) : 1;
    const parts = body!.replace(/,/g, " ").split(/\s+/).filter(Boolean);
    if (fn === "rgba" || fn === "rgb") {
      const channels = parts.slice(0, 3).map((part) => (part.endsWith("%") ? (parseFloat(part) / 100) * 255 : parseFloat(part)));
      const a = alphaText === undefined && parts.length > 3 ? number(parts[3]!) : alpha;
      return a > 0 && spread(channels) > 2;
    }
    if (fn === "color") return alpha > 0 && spread(parts.slice(1, 4).map((part) => number(part) * 255)) > 2;
    if (fn === "oklab" || fn === "oklch" || fn === "lab" || fn === "lch") {
      const [, a, b] = parts.map((part) => (part === "none" ? 0 : number(part)));
      const chroma = fn === "oklab" || fn === "lab" ? Math.hypot(a ?? 0, b ?? 0) : (a ?? 0);
      return alpha > 0 && chroma > (fn.startsWith("ok") ? 0.004 : 1.5);
    }
    return alpha > 0; // hsl()/hwb() never come back from getComputedStyle; if one does, count it so it is looked at
  };
  (window as unknown as MonoWindow).__mono = { chromatic, found: new Map() } as unknown as Mono;
}

/** Stage 2, runs in the page: `report`, which files a chromatic colour found in a computed value under its property. */
function installReport(): void {
  const mono = (window as unknown as MonoWindow).__mono;
  const COLOUR = /(?:rgba?|color|oklab|oklch|lab|lch|hsla?|hwb)\([^()]*\)/gi;
  const describe = (element: Element, pseudo: string): string => {
    const classes = typeof element.className === "string" ? element.className.trim().split(/\s+/).slice(0, 2).join(".") : "";
    const testid = element.getAttribute("data-testid");
    return `${element.tagName.toLowerCase()}${classes ? `.${classes}` : ""}${testid ? `[${testid}]` : ""}${pseudo}`;
  };
  mono.report = (element, pseudo, property, text) => {
    for (const colour of text.match(COLOUR) ?? []) {
      if (!mono.chromatic(colour)) continue;
      const key = `${property}|${colour}`;
      const entry = mono.found.get(key) ?? { property, value: colour, count: 0, samples: [] };
      entry.count += 1;
      if (entry.samples.length < 3) entry.samples.push(describe(element, pseudo));
      mono.found.set(key, entry);
    }
  };
}

/** Stage 3, runs in the page: `read`, every colour one element (or its ::before / ::after) paints. */
function installReader(): void {
  const mono = (window as unknown as MonoWindow).__mono;
  const { report } = mono;
  const drawsText = (element: Element, pseudo: string, style: CSSStyleDeclaration): boolean => {
    if (pseudo) return style.content !== "none" && style.content !== "normal" && style.content !== '""';
    return [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent!.trim() !== "")
      || element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement;
  };
  mono.read = (element, pseudo) => {
    const style = getComputedStyle(element, pseudo || null);
    if (pseudo && (style.content === "none" || style.content === "normal")) return;
    if (style.display === "none" || style.visibility === "hidden") return;
    if (drawsText(element, pseudo, style)) report(element, pseudo, "color", style.color);
    if (element instanceof HTMLInputElement && element.placeholder) report(element, pseudo, "placeholder", getComputedStyle(element, "::placeholder").color);
    report(element, pseudo, "background-color", style.backgroundColor);
    report(element, pseudo, "background-image", style.backgroundImage);
    for (const side of ["top", "right", "bottom", "left"] as const) {
      if (style.getPropertyValue(`border-${side}-style`) !== "none" && parseFloat(style.getPropertyValue(`border-${side}-width`)) > 0) report(element, pseudo, `border-${side}-color`, style.getPropertyValue(`border-${side}-color`));
    }
    if (style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0) report(element, pseudo, "outline-color", style.outlineColor);
    if (style.textDecorationLine !== "none") report(element, pseudo, "text-decoration-color", style.textDecorationColor);
    report(element, pseudo, "box-shadow", style.boxShadow);
    report(element, pseudo, "text-shadow", style.textShadow);
    if (element instanceof SVGElement && !pseudo) {
      if (style.fill !== "none") report(element, pseudo, "fill", style.fill);
      if (style.stroke !== "none") report(element, pseudo, "stroke", style.stroke);
    }
    if (style.accentColor !== "auto") report(element, pseudo, "accent-color", style.accentColor);
    report(element, pseudo, "caret-color", style.caretColor === "auto" ? "" : style.caretColor);
  };
}

/** Stage 4, runs in the page: walks the page with `read` and returns what stages 1 to 3 collected. */
function auditPage(): Violation[] {
  const { read, found } = (window as unknown as MonoWindow).__mono;
  // .offline-preview-banner is injected by routes/offlinePreview.ts into the test server only; it is not the app.
  const SKIP = "img, video, canvas, picture, iframe, object, embed, .offline-preview-banner";
  for (const element of document.body.querySelectorAll("*")) {
    if (element.closest(SKIP) || element.closest("[data-functional-color]")) continue;
    if (element.tagName === "SCRIPT" || element.tagName === "STYLE" || element.tagName === "NOSCRIPT") continue;
    read(element, "");
    read(element, "::before");
    read(element, "::after");
  }
  read(document.documentElement, "");
  read(document.body, "");
  return [...found.values()];
}

/** The page has settled: fonts are in and two frames have been painted. No fixed wait. */
export async function settled(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
}

/** Chromatic colours the browser paints on the page as it is now. Empty means the page is grey. */
export async function chromaticPaint(page: Page): Promise<Violation[]> {
  await settled(page);
  for (const stage of [installVerdict, installReport, installReader]) await page.evaluate(stage);
  return page.evaluate(auditPage);
}

export const THEMES = ["light", "dark"] as const;
export const SIZES = [{ width: 1280, height: 800 }, { width: 375, height: 812 }] as const;

/** Seeds the theme from the address (?mode=dark) before any script of the page runs, so one page object can visit both themes. */
export async function themeFromAddress(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const mode = new URLSearchParams(location.search).get("mode");
    if (mode === "light" || mode === "dark") localStorage.setItem("imggen2.themeMode", mode);
  });
}

export const printable = (violations: readonly Violation[]): string[] =>
  violations.map((v) => `${v.property} ${v.value} x${v.count}: ${v.samples.join(", ")}`);
