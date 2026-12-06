import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Default per-user locations for HeiTuz. Nothing here is shared with, or migrated from, any
 * other application: the settings/database root and the image library are HeiTuz's own.
 */

/** Settings, database, credentials and the runtime advertisement file. */
export function defaultConfigDir(home: string = homedir(), platform: NodeJS.Platform = process.platform): string {
  return platform === "darwin" ? join(home, "Library", "Application Support", "HeiTuz") : join(home, ".heituz");
}

/**
 * The config dir a process uses: IMGGEN2_CONFIG_DIR when set (the desktop app and the service pass it), else the per-user default.
 * Every reader of the config dir (config.ts, the session stores, the CLI, the doctor) goes through this one rule.
 */
export function resolveConfigDir(env: NodeJS.ProcessEnv = process.env, home: string = homedir(), platform: NodeJS.Platform = process.platform): string {
  return env.IMGGEN2_CONFIG_DIR || defaultConfigDir(home, platform);
}

/** File name of HeiTuz's own Grok session inside the config dir (see lib/xaiCredentialStore.ts). */
export const XAI_SESSION_FILENAME = "grok-auth.json";

/** Generated images (the library the user browses and backs up). */
/** Cut-outs of a library image live here; they belong to their source image, not to the library list. */
export const SEGMENTS_DIR_NAME = "segments";

export function defaultLibraryDir(home: string = homedir()): string {
  return join(home, "Documents", "HeiTuz", "Library");
}

/**
 * The library folder the server writes to, from the same inputs the server sees: an explicit
 * generated dir wins, a custom config dir keeps images beside it, otherwise the default library.
 */
export function resolveGeneratedDir({ generatedDir, configDir }: { generatedDir?: string; configDir?: string } = {}, home: string = homedir()): string {
  if (generatedDir) return generatedDir;
  return configDir ? join(configDir, "generated") : defaultLibraryDir(home);
}
