/**
 * Opens an address (already checked as https by the IPC handler) in the system browser and says whether that worked.
 * shell.openExternal rejects when the OS has no handler or refuses; the page learns that as { ok: false }.
 */
export async function openExternalPage(shell, url) {
  try {
    await shell.openExternal(url);
    return { ok: true };
  } catch {
    return { ok: false, reason: "open-failed" };
  }
}
