import type { PlanPageRequest } from "./creditPlan";

/**
 * What opening the web payment page told the app:
 *  opened       a window came back, so the browser let it open;
 *  unconfirmed  nothing came back (a pop-up blocker, or the desktop app handing the address to the system browser, which looks the same
 *               from the page): the page may or may not be open, so the screen only offers the address;
 *  failed       the page could not be opened for sure: no usable address (no `url`), or the window call threw (`url` is kept).
 */
export type PlanPageResult =
  | { readonly kind: "opened" }
  | { readonly kind: "unconfirmed"; readonly url: string }
  | { readonly kind: "failed"; readonly url?: string };

export interface PlanPageDeps {
  /** Asks the server for the page's address; the answer is untrusted until checked here. */
  requestLink(request: PlanPageRequest): Promise<unknown>;
  /** The desktop shell's own answer, when there is one: its main process opens the system browser and says whether that worked. */
  openExternalPage?(url: string): Promise<{ readonly ok: boolean }>;
  /** Opens the address in a new window; null when nothing came back. */
  openWindow(url: string): { readonly closed?: boolean } | null;
}

/** Only an https address is opened or offered for copying. */
export function httpsAddressOf(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try { return new URL(value).protocol === "https:" ? value : null; } catch { return null; }
}

function linkOf(answer: unknown): string | null {
  return answer && typeof answer === "object" ? httpsAddressOf((answer as { url?: unknown }).url) : null;
}

async function openViaShell(open: NonNullable<PlanPageDeps["openExternalPage"]>, url: string): Promise<PlanPageResult> {
  try { return (await open(url)).ok === true ? { kind: "opened" } : { kind: "failed", url }; } catch { return { kind: "failed", url }; }
}

export async function openPlanPageWith(deps: PlanPageDeps, request: PlanPageRequest): Promise<PlanPageResult> {
  let url: string | null;
  try { url = linkOf(await deps.requestLink(request)); } catch { return { kind: "failed" }; }
  if (!url) return { kind: "failed" };
  if (deps.openExternalPage) return openViaShell(deps.openExternalPage, url);
  let opened: { readonly closed?: boolean } | null;
  try { opened = deps.openWindow(url); } catch { return { kind: "failed", url }; }
  return !opened || opened.closed === true ? { kind: "unconfirmed", url } : { kind: "opened" };
}

