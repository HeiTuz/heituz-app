import type { RuntimeContext } from "../runtimeContext.js";
import { startFalLookup } from "../fal/lookup.js";
import type { RunCore } from "./core.js";
import { startKieLookup } from "./lookup.js";

/**
 * The lanes whose accepted work can be asked about again with a task id (supportsReconcile). A lane's `startLookup` runs the
 * GET-only look-up of one attempt in the background; `core.beginLookup` has already taken the attempt over. A lane that is
 * not here has nothing to ask.
 */
export interface TaskLane {
  readonly startLookup: (ctx: RuntimeContext, core: RunCore, jobId: string, attemptId: string) => Promise<void>;
}

export const taskLanes: Readonly<Record<string, TaskLane | undefined>> = {
  kie: { startLookup: startKieLookup },
  fal: { startLookup: startFalLookup },
};
