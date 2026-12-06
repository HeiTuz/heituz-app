export const DEVELOPMENT_PROBE_BUILD = true;
export const enabled = process.env.IMGGEN2_LIVE_PROBE === "1";
export const checkEnabled = enabled || process.env.IMGGEN2_LIVE_CHECK === "1";
const names = ["IMGGEN2_OAUTH_GENERATION_TIMEOUT_MS", "IMGGEN2_MAX_REF_COUNT", "IMGGEN2_MAX_REF_B64_BYTES", "IMGGEN2_OAUTH_MAX_EDIT_IMAGES"];
export const environment = Object.fromEntries(names.flatMap((name) => process.env[name] === undefined ? [] : [[name, process.env[name]!]]));
