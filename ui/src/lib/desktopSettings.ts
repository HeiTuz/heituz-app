// What the desktop app's main process hands the served UI for Settings > Desktop app (desktop/lib/settings.mjs,
// server.mjs snapshot(), phone-access.mjs phoneState()). Types only; the bridge itself is in desktopShell.ts.

export type ExistingServerPolicy = "ask" | "attach" | "takeover";

export interface DesktopSettingsValues {
  port: number;
  devLogging: boolean;
  existingServer: ExistingServerPolicy;
  openAtLogin: boolean;
  startHidden: boolean;
  menubarOnly: boolean;
  keepRunningOnClose: boolean;
  autoUpdate: boolean;
  configDir: string;
  nodeBinary: string;
}

/** A server another program started, which the desktop attached to instead of starting its own. */
export interface DesktopGuestServer {
  pid: number;
  launcher?: string;
  serviceManaged?: boolean;
  takeoverBlocker?: string | null;
}

export interface DesktopServerStatus {
  state: "starting" | "running" | "stopped" | "error";
  url?: string | null;
  pid?: number | null;
  lastError?: string | null;
  note?: string | null;
  ownership?: string | null;
  guest?: DesktopGuestServer | null;
}

export interface DesktopPhoneState {
  enabled: boolean;
  /** False while a server another program started is in use: the desktop cannot change its bind or token. */
  available: boolean;
  /** The app window gets null here (a native question comes first, see `revealPhoneToken`); a bundled page gets the token. */
  token: string | null;
  /** A token exists. Only the app window needs it, since it never receives the token itself. */
  configured?: boolean;
  /** The user said no to the native question, so the request changed nothing. */
  declined?: boolean;
  addresses: string[];
}

export interface DesktopInfo {
  appVersion: string;
  electron: string;
  node: string;
  platform: string;
  arch: string;
  updaterActive?: boolean;
  /** The settings folder the server uses when the setting is empty, on this machine. */
  defaultConfigDir?: string;
}

export const PORT_MIN = 1024;
export const PORT_MAX = 65535;

/** A port the settings store accepts (it silently keeps the old value otherwise). */
export function isValidPort(value: number): boolean {
  return Number.isInteger(value) && value >= PORT_MIN && value <= PORT_MAX;
}
