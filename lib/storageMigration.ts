import { readdir, stat } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { homedir } from "node:os";

interface StorageCtx {
  rootDir?: string;
  config?: { storage?: { generatedDir?: string } };
}

function resolveTargetDir(ctx: StorageCtx): string {
  return ctx.config?.storage?.generatedDir ?? join(ctx.rootDir ?? process.cwd(), "generated");
}

type EnvLike = NodeJS.ProcessEnv;

interface InspectOptions {
  env?: EnvLike;
}

/** An empty library is a normal state; only an unreadable folder reports "unknown". */
export async function inspectGeneratedStorage(ctx: StorageCtx, options: InspectOptions = {}) {
  const env = options.env || process.env;
  const targetDir = resolveTargetDir(ctx);
  const base = {
    targetDir,
    generatedDirLabel: labelPath(targetDir, env),
    overrides: {
      generatedDir: Boolean(env.IMGGEN2_GENERATED_DIR),
      configDir: Boolean(env.IMGGEN2_CONFIG_DIR),
    },
    doctorCommand: "heituz doctor",
  };
  try {
    return {
      ...base,
      ok: true,
      targetExists: await isDirectory(targetDir),
      targetFileCount: await countFiles(targetDir),
      state: "ok" as "ok" | "unknown",
    };
  } catch (err) {
    return {
      ...base,
      ok: false,
      targetExists: false,
      targetFileCount: 0,
      state: "unknown" as "ok" | "unknown",
      error: (err as { message?: string })?.message || String(err),
    };
  }
}

async function countFiles(dir: string): Promise<number> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    let count = 0;
    for (const entry of entries) {
      if (entry.name === ".trash") continue;
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) count += await countFiles(fullPath);
      else if (entry.isFile()) count += 1;
    }
    return count;
  } catch (err) {
    if ((err as { code?: string })?.code === "ENOENT") return 0;
    throw err;
  }
}

async function isDirectory(dir: string): Promise<boolean> {
  try {
    return (await stat(dir)).isDirectory();
  } catch {
    return false;
  }
}

function labelPath(targetPath: string, env: EnvLike = process.env): string {
  const home = env.IMGGEN2_TEST_HOME || homedir();
  const resolved = resolve(targetPath);
  const resolvedHome = resolve(home);
  if (resolved === resolvedHome) return "~";
  if (resolved.startsWith(resolvedHome + sep)) return `~${sep}${resolved.slice(resolvedHome.length + 1)}`;
  return resolved;
}
