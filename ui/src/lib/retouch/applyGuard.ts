export interface RetouchGuardArgs {
  /** The retouch panel is open on this image. */
  retouchOpen: boolean;
  /** The recipe still equals the defaults, so nothing would be lost. */
  neutral: boolean;
  /** The app's own confirmation; true means "discard and go on". */
  ask: () => Promise<boolean>;
  run: () => Promise<void>;
}

/**
 * Baking annotations rebuilds the image from the untouched original, so a retouch recipe that was never applied would
 * vanish without a word. With such a recipe open the bake waits for a yes; a no leaves everything as it was.
 */
export async function runWithRetouchGuard({ retouchOpen, neutral, ask, run }: RetouchGuardArgs): Promise<void> {
  if (retouchOpen && !neutral && !(await ask())) return;
  await run();
}

/** Leaving a retouch: never while an apply runs (it would save after the screen is gone), freely with nothing unapplied, otherwise after the app's own question. */
export function retouchLeaveDecision(state: { neutral: boolean; applying: boolean }, ask: () => Promise<boolean>): Promise<boolean> {
  if (state.applying) return Promise.resolve(false);
  if (state.neutral) return Promise.resolve(true);
  return ask();
}
