/**
 * Which versions of each user-installed agent CLI this app was checked with, and how versions are compared.
 *
 * Split out of ./status so the Claude Code build store (./claudeStore) can apply the same range without importing the status
 * module that uses it.
 *
 * MUST stay a leaf module: no imports.
 */
export type UserCliName = "codex" | "claude";

/** Inclusive floor and exclusive ceiling of the versions each CLI was checked with. */
export const SUPPORTED_VERSIONS: Record<UserCliName, { readonly min: string; readonly below?: string }> = {
  codex: { min: "0.157.0" },
  claude: { min: "2.1.259", below: "3.0.0" },
};

/** Dotted numeric triple from a `--version` line ("codex-cli 0.158.0", "2.1.259 (Claude Code)"). */
export function parseVersion(text: string): string | null {
  return /(\d+)\.(\d+)\.(\d+)/.exec(text)?.[0] ?? null;
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number), pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

export function versionSupported(cli: UserCliName, version: string): boolean {
  const range = SUPPORTED_VERSIONS[cli];
  return compareVersions(version, range.min) >= 0 && (range.below === undefined || compareVersions(version, range.below) < 0);
}
