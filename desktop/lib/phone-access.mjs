import { randomBytes } from "node:crypto";
import { networkInterfaces } from "node:os";

/**
 * Phone access: the desktop's own switch for the LAN access the server already has (IMGGEN2_HOST + IMGGEN2_LAN_TOKEN, plan
 * section 9 item 26). Off is the default and means a loopback bind with no token. On means a wildcard bind and a random token
 * that the desktop made and keeps in its settings file (0600); the token lives exactly as long as the switch stays on.
 */

const ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";
export const PHONE_TOKEN_PATTERN = /^[a-z2-7]{32}$/;
export const PHONE_HOST = "0.0.0.0";
export const LOOPBACK_HOST = "127.0.0.1";

/** 160 random bits as 32 characters of lowercase base32: strong enough to guess-proof a LAN, short enough to type on a phone. */
export function newPhoneToken(random = randomBytes) {
  const bytes = random(20);
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
      value &= (1 << bits) - 1;
    }
  }
  return out;
}

export function isPhoneToken(value) {
  return typeof value === "string" && PHONE_TOKEN_PATTERN.test(value);
}

/** The server environment for these settings. Always explicit, so nothing inherited can open the LAN while the switch is off. */
export function phoneServerEnv(settings) {
  if (settings?.phoneAccess === true && isPhoneToken(settings.phoneToken)) {
    return { IMGGEN2_HOST: PHONE_HOST, IMGGEN2_LAN_TOKEN: settings.phoneToken };
  }
  return { IMGGEN2_HOST: LOOPBACK_HOST, IMGGEN2_LAN_TOKEN: undefined };
}

/** The token header the desktop's own windows and probes send to their own server while phone access is on. */
export function phoneAuthHeaders(settings) {
  return settings?.phoneAccess === true && isPhoneToken(settings.phoneToken) ? { "x-imggen2-token": settings.phoneToken } : {};
}

/**
 * The header goes only to the server the desktop itself started (ownership "bundled") and only to that server's origin. A server
 * the desktop merely attached to belongs to another program, which must never receive this token.
 */
export function phoneHeadersFor(url, serverUrl, settings, ownership) {
  if (!serverUrl || ownership !== "bundled") return {};
  try {
    return new URL(url).origin === new URL(serverUrl).origin ? phoneAuthHeaders(settings) : {};
  } catch {
    return {};
  }
}

/** `fetch` that adds the token header, for the main process's own reads of its server (tray popup, busy check). `readServer` gives `{ url, ownership }`. */
export function withPhoneToken(fetchImpl, readSettings, readServer) {
  return (url, init = {}) => {
    const server = readServer();
    return fetchImpl(url, { ...init, headers: { ...init.headers, ...phoneHeadersFor(String(url), server?.url, readSettings(), server?.ownership) } });
  };
}

/** Private IPv4 addresses first (the ones a phone on the same Wi-Fi can reach), then any other external IPv4. */
export function lanAddresses(interfaces = networkInterfaces()) {
  const found = [];
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries ?? []) {
      if ((entry.family === "IPv4" || entry.family === 4) && !entry.internal && !entry.address.startsWith("169.254.")) found.push(entry.address);
    }
  }
  const isPrivate = (a) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a);
  return [...new Set(found)].sort((a, b) => Number(isPrivate(b)) - Number(isPrivate(a)));
}

/**
 * The phone section's state for the settings page: what is on, where to connect, and whether the switch can act at all (a server
 * another program started has its own bind and token; the desktop cannot change them).
 */
export function phoneState({ settings, status, interfaces }) {
  const on = settings.phoneAccess === true && isPhoneToken(settings.phoneToken);
  const guest = status?.ownership === "guest";
  return {
    enabled: on,
    available: !guest,
    token: on ? settings.phoneToken : "",
    addresses: on ? lanAddresses(interfaces).map((address) => `http://${address}:${settings.port}`) : [],
  };
}

/**
 * The phone switch's actions. A change restarts the server (through the settings store's change hook), so each one first asks
 * `confirmStop("restart")` (the busy guard every stop of the desktop's server shares, desktop/lib/busy-guard.mjs) and does
 * nothing when that is cancelled.
 */
export function createPhoneController({ settingsStore, getStatus, confirmStop, interfaces }) {
  const state = () => phoneState({ settings: settingsStore.get(), status: getStatus(), interfaces });
  async function guarded(change) {
    const status = getStatus();
    if (status?.ownership === "guest") return state();
    if (!(await confirmStop("restart"))) return state();
    change();
    return state();
  }
  return {
    state,
    setEnabled: (enabled) => (settingsStore.get().phoneAccess === (enabled === true) ? Promise.resolve(state()) : guarded(() => settingsStore.setPhoneAccess(enabled === true))),
    rotate: () => (settingsStore.get().phoneAccess === true ? guarded(() => settingsStore.rotatePhoneToken()) : Promise.resolve(state())),
  };
}
