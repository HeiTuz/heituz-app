import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * How the browser-driven tests start Chrome: the installed Chrome channel where there is one (a Mac, a CI image with Chrome),
 * else a Chromium that Playwright already installed under /opt/pw-browsers (cloud containers, Linux CI). Nothing is downloaded.
 */
const CHROME_PATHS = ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/opt/google/chrome/chrome"];
const PLAYWRIGHT_ROOT = "/opt/pw-browsers";

export function chromeLaunchOptions(): { channel: "chrome" } | { executablePath: string } {
  if (CHROME_PATHS.some((path) => existsSync(path)) || !existsSync(PLAYWRIGHT_ROOT)) return { channel: "chrome" };
  const chromium = readdirSync(PLAYWRIGHT_ROOT).filter((name) => /^chromium-\d+$/.test(name)).sort().reverse()
    .map((name) => join(PLAYWRIGHT_ROOT, name, "chrome-linux", "chrome")).find((path) => existsSync(path));
  return chromium ? { executablePath: chromium } : { channel: "chrome" };
}
