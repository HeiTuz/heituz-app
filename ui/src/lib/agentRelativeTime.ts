/**
 * "5 minutes ago" in the reader's language, for the conversation list. The unit is the largest one that fits (minute, hour,
 * day), and anything newer than a minute still reads as one minute so a fresh row never shows "0".
 */
export function formatAgentRelativeTime(timestamp: number, locale: string, now: number = Date.now()): string {
  const formatter = new Intl.RelativeTimeFormat(locale, { numeric: "always", style: "short" });
  const minutes = Math.max(1, Math.round((now - timestamp) / 60_000));
  if (minutes < 60) return formatter.format(-minutes, "minute");
  const hours = Math.round(minutes / 60);
  if (hours < 24) return formatter.format(-hours, "hour");
  return formatter.format(-Math.round(hours / 24), "day");
}
