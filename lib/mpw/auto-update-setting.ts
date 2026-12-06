import type { Distribution } from "../productBoundary.js";

/**
 * `mpw.autoUpdate` as a start reads it: the environment, then the config file, then the default of the build.
 *
 * The product build is the one people install and never rebuild, so it is the one that has to fetch MPW releases by
 * itself: on by default there. A development or test checkout stays off unless asked, so running the repository asks no
 * host anything. Pure: `config.ts` calls it once when it loads, and the settings read it again against the saved file.
 */

export type MpwAutoUpdateSource = "env" | "file" | "default";

export interface MpwAutoUpdateSetting {
  readonly value: boolean;
  /** Where the value comes from. `env` cannot be changed from the settings: the variable wins over the file. */
  readonly source: MpwAutoUpdateSource;
}

export const mpwAutoUpdateDefault = (distribution: Distribution): boolean => distribution === "product";

const given = (value: unknown): boolean => value !== undefined && value !== "";

// The same reading as `pickBool` in config.ts, so the value shown in the settings is the one the next start decides by.
const truthy = (value: unknown): boolean => typeof value === "boolean" ? value : ["1", "true", "yes"].includes(String(value).toLowerCase());

/** `defaultValue` is `mpwAutoUpdateDefault` of the build, read once by config.ts. */
export function resolveMpwAutoUpdateSetting(input: { readonly envValue?: unknown; readonly fileValue?: unknown; readonly defaultValue: boolean }): MpwAutoUpdateSetting {
  if (given(input.envValue)) return { value: truthy(input.envValue), source: "env" };
  if (given(input.fileValue)) return { value: truthy(input.fileValue), source: "file" };
  return { value: input.defaultValue, source: "default" };
}
