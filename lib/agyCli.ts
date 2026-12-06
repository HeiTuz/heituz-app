import { existsSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { homedir } from "node:os";

export function agyCommandName(platform = process.platform): string {
  return platform === "win32" ? "agy.cmd" : "agy";
}

export function agyLocalBinCandidates(
  home = homedir(),
  platform = process.platform,
): string[] {
  const command = agyCommandName(platform);
  return [
    join(home, ".local", "bin", command),
    join(home, ".npm-global", "bin", command),
  ];
}

export function resolveAgyBin(
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
  platform = process.platform,
): string {
  if (env.IMGGEN2_AGY_BIN) {
    if (!existsSync(env.IMGGEN2_AGY_BIN)) {
      console.warn(`[imggen2-agy] IMGGEN2_AGY_BIN is set to "${env.IMGGEN2_AGY_BIN}" but the file does not exist. Falling back to PATH lookup.`);
    } else {
      return env.IMGGEN2_AGY_BIN;
    }
  }
  return agyLocalBinCandidates(home, platform).find((candidate) => existsSync(candidate))
    ?? agyCommandName(platform);
}

export function buildAgyPathEnv(
  env: NodeJS.ProcessEnv = process.env,
  agyBin = resolveAgyBin(env),
): string {
  const basePath = env.PATH || "";
  if (agyBin === agyCommandName() || agyBin === "agy") return basePath;
  return `${dirname(agyBin)}${delimiter}${basePath}`;
}

/**
 * The one folder, besides the cache and temp folders, the app reads the agy CLI's artifact from: the absolute path in
 * IMGGEN2_AGY_ARTIFACT_DIR, which the user sets for the CLI they installed. There is no default, so a CLI's dot folder under
 * the home directory is never read unless the user names it (plan section 9 item 28).
 */
export function agyArtifactDir(env: NodeJS.ProcessEnv = process.env): string | null {
  const dir = env.IMGGEN2_AGY_ARTIFACT_DIR?.trim();
  return dir && isAbsolute(dir) ? dir : null;
}
