/** What the tray shows while the busy guard waits for a generation to finish before it quits, updates or restarts. */

import { busyText } from "./busy-text.mjs";

const KINDS = ["quit", "update", "restart"];

/** The one-line status for `kind`, or null when nothing is being waited for. */
export function waitLabel(locale, kind) {
  return KINDS.includes(kind) ? busyText(locale).waiting[kind] : null;
}

/** Menu items placed first: the disabled status line and the item that cancels the wait. Empty when not waiting. */
export function waitMenuItems(locale, kind, cancel) {
  const label = waitLabel(locale, kind);
  if (!label) return [];
  return [
    { label, enabled: false },
    { label: busyText(locale).cancelWait, click: cancel },
    { type: "separator" },
  ];
}
