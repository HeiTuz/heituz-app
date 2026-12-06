/**
 * What the desktop does when it has no tray to come back through.
 *
 * Electron gives no way to learn whether a tray icon is actually shown: on Linux `new Tray()` succeeds on a bare X server or a
 * window manager without a StatusNotifier host and the icon is simply nowhere. So the desktop treats the tray as absent when
 * creating it failed, and on Linux it never starts with the window hidden. Closing the last window then quits instead of
 * hiding HeiTuz where nobody can reach it. macOS and Windows keep their behaviour while their tray exists.
 *
 * Pure: no electron import, so the rules are tested directly.
 */

/**
 * `build()` makes the tray; a throw means "no tray" (logged), never a failed start.
 * @param {() => any} build
 * @param {{ warn: (line: string) => void }} [logger]
 */
export function createTrayOrNull(build, logger = console) {
  try {
    return build() ?? null;
  } catch (error) {
    logger.warn(`[desktop] tray unavailable: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

/**
 * Whether closing the last window keeps HeiTuz running: the saved switch, and only with a way back. That is the tray, or on
 * macOS the Dock icon while "menu bar only" is off (the Dock is hidden with it, and then only the tray is left).
 */
export function keepsRunningOnClose(settings, trayAvailable, platform = process.platform) {
  if (settings?.keepRunningOnClose !== true) return false;
  return trayAvailable === true || (platform === "darwin" && settings?.menubarOnly !== true);
}

/** The settings the window and quit logic act on: the saved ones, with "keep running" off while there is no way back. */
export function effectiveSettings(settings, trayAvailable, platform = process.platform) {
  return keepsRunningOnClose(settings, trayAvailable, platform) || settings?.keepRunningOnClose !== true ? settings : { ...settings, keepRunningOnClose: false };
}

/**
 * Whether this launch starts with no window. Only a login launch with "start hidden" on, only with a tray, and never on Linux,
 * where a created tray may still be invisible.
 */
export function startsHidden({ settings, origin, trayAvailable, platform = process.platform }) {
  return settings?.startHidden === true && origin === "login" && trayAvailable === true && platform !== "linux";
}
