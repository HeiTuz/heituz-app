import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isPhoneToken, newPhoneToken } from "./phone-access.mjs";

export const DEFAULT_PORT = 47333;

export const DEFAULT_SETTINGS = Object.freeze({
  port: DEFAULT_PORT,
  openAtLogin: false,
  startHidden: false,
  menubarOnly: false,
  keepRunningOnClose: true,
  autoUpdate: true,
  lastRunVersion: "",
  devLogging: false,
  nodeBinary: "",
  configDir: "",
  // What to do when another (non-bundled) HeiTuz server already runs at startup.
  existingServer: "ask",
  // Phone access (lib/phone-access.mjs): off by default. The token exists only while the switch is on and is never set through update().
  phoneAccess: false,
  phoneToken: "",
  // Development edition only: off narrows the server and page to the product boundary. A product edition ignores it.
  developmentFeatures: true,
});

/**
 * The defaults on `platform`. Linux starts with "keep running when the window closes" off: many Linux sessions have no tray
 * host (a bare X server, a window manager without a StatusNotifier area), and a hidden app with no icon to come back through
 * looks like an app that never quit. A value the user saved is read as saved on every platform.
 */
export function defaultSettings(platform = process.platform) {
  return platform === "linux" ? { ...DEFAULT_SETTINGS, keepRunningOnClose: false } : { ...DEFAULT_SETTINGS };
}

const BOOL_KEYS = ["openAtLogin", "startHidden", "menubarOnly", "keepRunningOnClose", "autoUpdate", "devLogging", "developmentFeatures"];
const STR_KEYS = ["nodeBinary", "configDir", "lastRunVersion"];
const ENUM_KEYS = { existingServer: ["ask", "attach", "takeover"] };

const isPort = (value) => Number.isInteger(value) && value >= 1024 && value <= 65535;

export function sanitizeSettings(input, platform = process.platform) {
  const src = input && typeof input === "object" ? input : {};
  const out = defaultSettings(platform);
  if (isPort(Number(src.port))) out.port = Number(src.port);
  for (const key of BOOL_KEYS) {
    if (typeof src[key] === "boolean") out[key] = src[key];
  }
  for (const key of STR_KEYS) {
    if (typeof src[key] === "string") out[key] = src[key].trim();
  }
  for (const [key, allowed] of Object.entries(ENUM_KEYS)) {
    if (allowed.includes(src[key])) out[key] = src[key];
  }
  // Fail closed: a switch without a well-formed token (a hand-edited file) reads as off.
  const phoneOn = src.phoneAccess === true && isPhoneToken(src.phoneToken);
  out.phoneAccess = phoneOn;
  out.phoneToken = phoneOn ? src.phoneToken : "";
  return out;
}

/** Only the fields of a patch the store would accept; a bad value leaves the stored one alone instead of resetting it to the default. */
function acceptedPatch(patch) {
  const out = {};
  for (const [key, value] of Object.entries(patch)) {
    if (key === "port") {
      if (isPort(Number(value))) out.port = Number(value);
    } else if (BOOL_KEYS.includes(key)) {
      if (typeof value === "boolean") out[key] = value;
    } else if (STR_KEYS.includes(key)) {
      if (typeof value === "string") out[key] = value;
    } else if (ENUM_KEYS[key]?.includes(value)) {
      out[key] = value;
    }
  }
  return out;
}

export class SettingsStore {
  constructor(filePath, { platform = process.platform } = {}) {
    this.filePath = filePath;
    this.platform = platform;
    this.value = this.#read();
    this.listeners = new Set();
  }

  #read() {
    if (!existsSync(this.filePath)) return defaultSettings(this.platform);
    try {
      return sanitizeSettings(JSON.parse(readFileSync(this.filePath, "utf-8")), this.platform);
    } catch {
      return defaultSettings(this.platform);
    }
  }

  get() {
    return { ...this.value };
  }

  /** The phone switch and its token are not settable here (acceptedPatch leaves them out); see setPhoneAccess. */
  update(patch) {
    return this.#commit({ ...this.value, ...acceptedPatch(patch && typeof patch === "object" ? patch : {}) });
  }

  /** On makes a fresh token; off discards it (it is not kept in the file). */
  setPhoneAccess(enabled) {
    const token = enabled ? (isPhoneToken(this.value.phoneToken) ? this.value.phoneToken : newPhoneToken()) : "";
    return this.#commit({ ...this.value, phoneAccess: enabled === true, phoneToken: token });
  }

  /** A new token while the switch is on; the server restarts with it and every session of the old token ends. */
  rotatePhoneToken() {
    if (!this.value.phoneAccess) return this.get();
    return this.#commit({ ...this.value, phoneToken: newPhoneToken() });
  }

  #commit(raw) {
    const next = sanitizeSettings(raw, this.platform);
    const changed = Object.keys(next).filter((k) => next[k] !== this.value[k]);
    this.value = next;
    this.#write();
    if (changed.length) for (const fn of this.listeners) fn(this.get(), changed);
    return this.get();
  }

  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  #write() {
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.value, null, 2) + "\n", { mode: 0o600 });
    renameSync(tmp, this.filePath);
  }
}

export function createSettingsStore(userDataDir, options = {}) {
  return new SettingsStore(join(userDataDir, "desktop-settings.json"), options);
}
