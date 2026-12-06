import { join } from "node:path";

export const DEV_APP_NAME = "HeiTuz Dev";
export const DEV_PORT = 47343;

/**
 * The development checkout runs as its own app beside an installed HeiTuz: another name (so its own
 * userData, settings and single-instance lock), its own server data folder, and its own port. Without
 * this a dev run and the installed app share one database and credentials, and whichever starts second
 * finds the other's server on 47333 and attaches to it. Packaged builds and the offline preview keep
 * their own rules and get null here.
 */
export function devProfile({ isPackaged, offlinePreview, appDataDir, env = process.env }) {
  if (isPackaged || offlinePreview) return null;
  return {
    name: DEV_APP_NAME,
    configDir: env.IMGGEN2_CONFIG_DIR || join(appDataDir, DEV_APP_NAME, "data"),
    port: DEV_PORT,
  };
}

/** Moves a fresh dev settings file off the installed app's default port; a port the developer chose stays. */
export function devSettingsPatch(settings, profile, defaultPort) {
  if (!profile) return null;
  const patch = {};
  if (settings.port === defaultPort) patch.port = profile.port;
  if (!settings.configDir) patch.configDir = profile.configDir;
  return Object.keys(patch).length ? patch : null;
}
