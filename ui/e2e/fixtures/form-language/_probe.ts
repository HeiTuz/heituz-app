import type { Page } from "@playwright/test";

/**
 * The shape of a form-language probe (plan v2 V1, V2) and how one is measured. Every bundle that draws controls adds a shard
 * `fixtures/form-language/<bundle>.ts` that exports `probes: readonly FormLanguageProbe[]`; `ui-form-language.spec.ts` (F2) lists the shards it runs.
 * A probe names a control a screen draws, the screen's hash route and viewport, and the computed values the control must have there. A value left
 * out is not checked. `count: "all"` measures every match, the default only the first. A control no screen draws yet is not a probe: the shard says
 * where it is checked meanwhile (a `deferred` list).
 */
export interface FormLanguageProbe {
  readonly id: string;
  /** The hash route that shows the control. */
  readonly hash: `#${string}`;
  /** Default 1280x800 (a phone probe says 375x812). */
  readonly viewport?: { readonly width: number; readonly height: number };
  /** The page needs the desktop shell's bridge to show the control (the rows of the settings' desktop block). */
  readonly desktopBridge?: boolean;
  /** The element whose box is measured. It must be on the screen, not one that only exists. */
  readonly selector: string;
  readonly count?: "first" | "all";
  /** Computed values in CSS px (V2: heights 28, 32 or 36, 44 on a phone; control radius 10; 1px edge). */
  readonly height?: number;
  readonly width?: number;
  readonly radius?: number;
  readonly borderWidth?: number;
  /** The element, a descendant or the box around it carries an `astryx-*` class (V1). */
  readonly astryx?: boolean;
  readonly note?: string;
}

export const DESKTOP_VIEWPORT = { width: 1280, height: 800 } as const;
export const PHONE_VIEWPORT = { width: 375, height: 812 } as const;

export interface Measured { readonly height: number; readonly width: number; readonly radius: number; readonly borderWidth: number; readonly astryx: boolean }

/** What the desktop shell's main process says, as much as the desktop block of the settings needs to draw its rows. */
export async function installDesktopBridge(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const values = { port: 47333, devLogging: false, existingServer: "ask", openAtLogin: false, startHidden: false, menubarOnly: false, keepRunningOnClose: true, autoUpdate: true, configDir: "/tmp/imggen2", nodeBinary: "" };
    (window as unknown as { imggen2Desktop: unknown }).imggen2Desktop = {
      openSettings() {},
      getSettings: async () => values,
      getStatus: async () => ({ state: "running", url: "http://127.0.0.1:47333", pid: 1, ownership: "own" }),
      getInfo: async () => ({ appVersion: "0", electron: "0", node: "0", platform: "test", arch: "test" }),
      getPhoneState: async () => ({ enabled: false, available: true, addresses: [], token: null }),
      getPendingRestart: async () => [],
      onStatus: () => () => {},
    };
  });
}

/** The measured elements of a probe: the first match, or every match for `count: "all"`. Empty when the selector finds nothing. */
export async function measureAll(page: Page, probe: FormLanguageProbe): Promise<Measured[]> {
  return page.evaluate(({ selector, all }) => {
    const nodes = [...document.querySelectorAll<HTMLElement>(selector)];
    return (all ? nodes : nodes.slice(0, 1)).map((element) => {
      const box = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      const astryx = element.closest('[class*="astryx-"]') !== null || [element, ...element.querySelectorAll("*")].some((node) => [...node.classList].some((name) => name.startsWith("astryx-")));
      return { height: Math.round(box.height), width: Math.round(box.width), radius: Math.round(Number.parseFloat(style.borderTopLeftRadius) || 0), borderWidth: Math.round(Number.parseFloat(style.borderTopWidth) || 0), astryx };
    });
  }, { selector: probe.selector, all: probe.count === "all" });
}
