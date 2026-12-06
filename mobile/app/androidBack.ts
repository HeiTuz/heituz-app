export type AndroidBackAction =
  | 'closeViewer'
  | 'faceBack'
  | 'trialBack'
  | 'closeStyle'
  | 'popStack';

export type AndroidBackState = {
  viewer: string | null;
  faceOpen: boolean;
  trialPage: number | null | undefined;
  trialStyle: unknown | null;
  stackLength: number;
};

/**
 * Resolves the top-most Android hardware/gesture back action in priority order:
 * 1. Photo viewer -> close viewer
 * 2. Face enrollment flow -> step back
 * 3. Account/trial modal page -> step back
 * 4. Style detail -> close style
 * 5. Tab navigation stack -> pop route
 * 6. Tab root -> false (let Android exit the app)
 */
export function resolveAndroidBackAction(state: AndroidBackState): AndroidBackAction | false {
  if (state.viewer !== null) return 'closeViewer';
  if (state.faceOpen) return 'faceBack';
  if (state.trialPage !== null && state.trialPage !== undefined) return 'trialBack';
  if (state.trialStyle !== null) return 'closeStyle';
  if (state.stackLength > 0) return 'popStack';
  return false;
}
