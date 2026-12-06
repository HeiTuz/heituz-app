import { randomUUID } from "node:crypto";
import { LOOPBACK_HOST, phoneServerEnv } from "./phone-access.mjs";

/**
 * The environment the desktop shares with everything it runs: the server child
 * and the bundled CLI it asks about the runtime. Both must see the same port and
 * config directory, or the CLI inspects a different server than the one the
 * desktop manages.
 */
export function desktopRuntimeEnv(settings, { forServer = false, base = process.env, edition = "product" } = {}) {
  const env = { ...base, IMGGEN2_PORT: String(settings.port) };
  for (const key of ["IMGGEN2_DESKTOP", "IMGGEN2_SERVICE", "IMGGEN2_LAUNCHER", "IMGGEN2_BOOT_ID", "IMGGEN2_STRICT_PORT"]) delete env[key];
  if (settings.configDir) env.IMGGEN2_CONFIG_DIR = settings.configDir;
  // Loopback and no token unless phone access is on, whatever the shell that started the desktop had exported.
  for (const [key, value] of Object.entries(phoneServerEnv(settings))) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  // Development features are loopback-only: off, or reachable from the LAN, narrows the server to the product boundary.
  // The development-key flags exist only on the development edition; the key loader throws off loopback, so they follow the host.
  delete env.IMGGEN2_KIE_DEVELOPMENT;
  if (edition === "development") {
    if (settings.developmentFeatures === false || env.IMGGEN2_HOST !== LOOPBACK_HOST) env.IMGGEN2_PRODUCT_BOUNDARY = "1";
    else {
      delete env.IMGGEN2_PRODUCT_BOUNDARY;
      env.IMGGEN2_KIE_DEVELOPMENT = "1";
    }
  }
  if (settings.devLogging) {
    env.IMGGEN2_DEV = "1";
    env.IMGGEN2_LOG_LEVEL = env.IMGGEN2_LOG_LEVEL || "debug";
  }
  if (forServer) {
    env.IMGGEN2_DESKTOP = "1";
    env.IMGGEN2_BOOT_ID = randomUUID();
    // The port was just proven free; a server that races in must not push ours to another port.
    env.IMGGEN2_STRICT_PORT = "1";
  }
  return env;
}
