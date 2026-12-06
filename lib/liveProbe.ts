interface ProbeBuild {
  readonly DEVELOPMENT_PROBE_BUILD: boolean;
  readonly enabled: boolean;
  readonly checkEnabled: boolean;
  readonly environment: Record<string, string>;
}

let build: ProbeBuild = { DEVELOPMENT_PROBE_BUILD: false, enabled: false, checkEnabled: false, environment: {} };
export async function initializeLiveProbe(): Promise<void> {
  try {
    build = await import("./dev/liveProbeBuild.js");
  } catch (error) {
    if (!(error && typeof error === "object" && "code" in error && error.code === "ERR_MODULE_NOT_FOUND")) throw error;
  }
}

export const isLiveProbe = (): boolean => build.DEVELOPMENT_PROBE_BUILD && build.enabled;
export const isLiveCheck = (): boolean => build.DEVELOPMENT_PROBE_BUILD && build.checkEnabled;
export function probeLimit(name: string, fallback: number): number {
  if (!isLiveProbe()) return fallback;
  const value = Number(build.environment[name]);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}
export function liveProbeHealth(): Record<string, unknown> {
  return isLiveProbe() ? { liveCheck: true, probe: true, probeEnv: { ...build.environment }, probeFeatures: ["OAUTH_MAX_EDIT_IMAGES"] } : isLiveCheck() ? { liveCheck: true } : {};
}
