import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * What a test's child process must inherit from an isolated run (scripts/isolated.sh) even
 * when the test builds the child's environment from scratch:
 *
 *  - HOME (and USERPROFILE where the parent has one). Without it `os.homedir()` falls back
 *    to the passwd entry, which is the real user's home.
 *  - the `--import=.../no-external-network.mjs` preload in NODE_OPTIONS, so a child cannot
 *    reach a real provider either. Nothing else from NODE_OPTIONS crosses over: an ambient
 *    loader flag from the developer's shell stays out.
 */
const PRELOAD_NAME = "no-external-network.mjs";

/** The network-block `--import` options of `env.NODE_OPTIONS`, normalised, or undefined. */
export function networkBlockNodeOptions(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const tokens = (env.NODE_OPTIONS ?? "").split(/\s+/).filter(Boolean);
  const found: string[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (token.startsWith("--import=") && token.endsWith(PRELOAD_NAME)) found.push(token);
    else if (token === "--import" && tokens[i + 1]?.endsWith(PRELOAD_NAME)) found.push(`--import=${tokens[i + 1]}`);
  }
  return found.length > 0 ? found.join(" ") : undefined;
}

/** The parent's HOME; a path that does not exist when it has none, never the real home. */
export function inheritedHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.HOME || env.USERPROFILE || join(tmpdir(), "imggen2-no-home");
}

/** HOME, USERPROFILE and the network-block preload to spread into a child's `env`. */
export function isolationEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const options = networkBlockNodeOptions(env);
  return {
    // Server discovery in a test never falls back to the installed app on the default port (2026-10-16 incident).
    IMGGEN2_NO_DEFAULT_SERVER: "1",
    HOME: inheritedHome(env),
    ...(env.USERPROFILE ? { USERPROFILE: env.USERPROFILE } : {}),
    ...(options ? { NODE_OPTIONS: options } : {}),
  };
}
