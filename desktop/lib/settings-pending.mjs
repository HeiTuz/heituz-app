/** Settings the running server reads only when it starts. A changed one waits for the next (re)start. */
export const RESTART_KEYS = Object.freeze(["port", "devLogging", "nodeBinary", "configDir", "developmentFeatures"]);

/** The values of RESTART_KEYS a server is started with. */
export function startedWithOf(settings) {
  return Object.fromEntries(RESTART_KEYS.map((key) => [key, settings?.[key]]));
}

/** The keys whose saved value differs from the one the running server was started with; none when no bundled server runs. */
export function pendingRestartKeys(saved, startedWith) {
  if (!startedWith) return [];
  return RESTART_KEYS.filter((key) => saved?.[key] !== startedWith[key]);
}
