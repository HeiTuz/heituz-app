import type { PhosphorName } from "../../icons/phosphorPaths";
import type { StatusTone } from "../../../i18n/uiStatus";

export type { StatusTone } from "../../../i18n/uiStatus";

/** The shape of the line a tone draws around itself: a second signal beside the icon and the label, so no status is told by colour alone. */
export type StatusLine = "bar" | "dotted" | "solid" | "none";

export interface StatusToneSpec {
  readonly icon: PhosphorName;
  readonly line: StatusLine;
  /** A live-region role only where the tone announces itself: an error interrupts, a finished step is polite. */
  readonly role?: "alert" | "status";
}

/** What each tone shows besides its words. The stylesheet draws the same line per `data-tone` (ui-feedback.css); the state-signal contract reads both. */
export const STATUS_TONES: Readonly<Record<StatusTone, StatusToneSpec>> = {
  error: { icon: "x-circle", line: "bar", role: "alert" },
  warning: { icon: "warning", line: "dotted" },
  done: { icon: "check-circle", line: "solid", role: "status" },
  info: { icon: "info", line: "none" },
  progress: { icon: "arrow-clockwise", line: "none" },
  stalled: { icon: "clock-counter-clockwise", line: "dotted" },
};

export const STATUS_TONE_NAMES = Object.keys(STATUS_TONES) as readonly StatusTone[];

/** How a status is announced: `off` says nothing on its own, `polite` waits for a pause (role status), `assertive` interrupts (role alert). */
export type StatusLive = "off" | "polite" | "assertive";

/** `data-*` attributes the status carries to its root, for the page or a test that reads them. */
export type StatusDataAttributes = { readonly [attribute in `data-${string}`]?: string | boolean };

/** The role of a live setting: the tone's own when none is asked for. */
export function statusRole(live: StatusLive | undefined, own: StatusToneSpec["role"]): "alert" | "status" | undefined {
  if (live === undefined) return own;
  return live === "off" ? undefined : live === "assertive" ? "alert" : "status";
}

/** The `data-*` entries of a props object (and nothing else), to spread onto a root element. */
export function dataAttributesOf(props: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(props).filter(([name]) => name.startsWith("data-")));
}
