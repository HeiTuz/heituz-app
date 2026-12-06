import type { SessionSummary } from "./api-sessions";

/**
 * The name of the session being edited on the canvas, as the title strip shows it: the active session's title, or null while the
 * session list has not answered for that id or the title is blank (nothing is claimed then, so the strip stays away).
 */
export function activeSessionTitleOf(
  sessions: readonly SessionSummary[],
  activeSessionId: string | null,
): string | null {
  if (!activeSessionId) return null;
  const title = sessions.find((session) => session.id === activeSessionId)?.title.trim();
  return title ? title : null;
}
