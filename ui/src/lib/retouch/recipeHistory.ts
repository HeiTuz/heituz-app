/**
 * Undo/redo history for the retouch recipe: a pure reducer, no React and no store.
 *
 * The history holds whole recipes (plain JSON, treated as immutable), so a step is just a
 * recipe that was current once. Rules:
 *  - `push` with the same gesture id as the previous push folds into that step (one slider
 *    drag, one brush stroke = one undo). No gesture id always opens a new step.
 *  - Pushing a recipe equal to the current one adds nothing.
 *  - A gesture that ends where it began (net zero) leaves no step behind, and leaves the history
 *    exactly as it was before the gesture opened: the oldest step that the opening cut off
 *    comes back and the redo stack is restored.
 *  - At most `limit` undo steps are kept; the oldest is dropped first.
 *  - Any change clears the redo stack. (A gesture that nets to zero is not a change.)
 *  - `reset` records an initialisation as its own step: it never merges with the gesture
 *    before it or after it, and resetting an already-default recipe adds nothing.
 *  - Undo and redo end the running gesture, so a later push with the same id is a new step.
 *  - `amend` fixes the history up without a step: the same change goes to the current recipe and to every recipe
 *    the history still keeps. It is for values the screen fills in by itself (the pose boundaries, a mask snapshot),
 *    which the user did not do and so cannot undo.
 *
 * Every function returns the same history object when nothing changed, so callers (and
 * React) can tell a no-op by identity. The wiring to the canvas shortcuts, and the priority
 * against the brush, spot and mask undo stacks, belongs to the component layer: it asks
 * `canUndo`/`canRedo`/`isHistoryEmpty` and decides who handles Cmd+Z.
 */
import type { RetouchRecipe } from "./recipe";

export const DEFAULT_HISTORY_LIMIT = 50;

export interface RecipeHistory {
  /** Recipes before `present`, oldest first. Its length is the undo depth. */
  readonly past: readonly RetouchRecipe[];
  readonly present: RetouchRecipe;
  /** Recipes after `present`, nearest first. Its length is the redo depth. */
  readonly future: readonly RetouchRecipe[];
  /** Maximum undo depth. */
  readonly limit: number;
  /** Gesture id of the step that `present` belongs to, or null when the next push must open a step. */
  readonly gesture: string | null;
  /**
   * The undo and redo stacks as they were just before the running gesture opened its step, so a
   * gesture that nets to zero can put them back untouched. Non-null exactly while `gesture` is.
   */
  readonly rollback: { readonly past: readonly RetouchRecipe[]; readonly future: readonly RetouchRecipe[] } | null;
}

export type RecipeHistoryAction =
  | { type: "push"; recipe: RetouchRecipe; gestureId?: string | null }
  | { type: "reset"; recipe: RetouchRecipe }
  | { type: "undo" }
  | { type: "redo" }
  | { type: "endGesture" }
  | { type: "clear"; recipe: RetouchRecipe }
  | { type: "amend"; change: (recipe: RetouchRecipe) => RetouchRecipe };

function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === "number" && typeof b === "number") return Number.isNaN(a) && Number.isNaN(b);
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, index) => jsonEqual(item, b[index]));
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  // A key holding undefined is the same as a missing key once the recipe is saved as JSON.
  const leftKeys = Object.keys(left).filter((key) => left[key] !== undefined);
  const rightKeys = Object.keys(right).filter((key) => right[key] !== undefined);
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every((key) => jsonEqual(left[key], right[key]));
}

/** Structural equality for recipes (plain JSON; NaN equals NaN so a corrupt value cannot spin a step per push). */
export function recipesEqual(a: RetouchRecipe, b: RetouchRecipe): boolean {
  return jsonEqual(a, b);
}

function checkedLimit(limit: number): number {
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError(`history limit must be an integer >= 1, got ${limit}`);
  return limit;
}

/** A history that holds only `recipe`: nothing to undo or redo. Use it when a new photo or a freshly applied version loads. */
export function createRecipeHistory(recipe: RetouchRecipe, limit: number = DEFAULT_HISTORY_LIMIT): RecipeHistory {
  return { past: [], present: recipe, future: [], limit: checkedLimit(limit), gesture: null, rollback: null };
}

/** The history with the same limit but a new baseline and no steps. */
export function clearRecipeHistory(history: RecipeHistory, recipe: RetouchRecipe): RecipeHistory {
  return createRecipeHistory(recipe, history.limit);
}

function openStep(history: RecipeHistory, recipe: RetouchRecipe, gesture: string | null): RecipeHistory {
  const past = [...history.past, history.present];
  if (past.length > history.limit) past.splice(0, past.length - history.limit);
  // Keep the untouched stacks only while a gesture can still fold back to its start.
  const rollback = gesture === null ? null : { past: history.past, future: history.future };
  return { past, present: recipe, future: [], limit: history.limit, gesture, rollback };
}

function foldIntoStep(history: RecipeHistory, recipe: RetouchRecipe): RecipeHistory {
  const before = history.past[history.past.length - 1];
  // The gesture came back to where it started: undo the opening of its step as a whole (the
  // step, the oldest step the limit cut off, and the redo stack) instead of keeping a no-op.
  if (before !== undefined && history.rollback !== null && recipesEqual(before, recipe)) {
    return { past: history.rollback.past, present: recipe, future: history.rollback.future, limit: history.limit, gesture: null, rollback: null };
  }
  return { ...history, present: recipe };
}

/** Records `recipe` as the new current recipe. `gestureId` folds consecutive pushes of one gesture into a single step. */
export function pushRecipe(history: RecipeHistory, recipe: RetouchRecipe, gestureId?: string | null): RecipeHistory {
  if (recipesEqual(history.present, recipe)) return history;
  const gesture = gestureId ?? null;
  if (gesture !== null && gesture === history.gesture) return foldIntoStep(history, recipe);
  return openStep(history, recipe, gesture);
}

/** Records an initialisation as one step of its own (never merged with a neighbouring gesture). */
export function resetRecipe(history: RecipeHistory, recipe: RetouchRecipe): RecipeHistory {
  if (recipesEqual(history.present, recipe)) return history;
  return openStep(history, recipe, null);
}

/** Closes the running gesture: the next push opens a new step even if it reuses the id. */
export function endRecipeGesture(history: RecipeHistory): RecipeHistory {
  return history.gesture === null ? history : { ...history, gesture: null, rollback: null };
}

export function undoRecipe(history: RecipeHistory): RecipeHistory {
  if (history.past.length === 0) return history;
  const present = history.past[history.past.length - 1];
  return { past: history.past.slice(0, -1), present, future: [history.present, ...history.future], limit: history.limit, gesture: null, rollback: null };
}

export function redoRecipe(history: RecipeHistory): RecipeHistory {
  if (history.future.length === 0) return history;
  const [present, ...future] = history.future;
  return { past: [...history.past, history.present], present, future, limit: history.limit, gesture: null, rollback: null };
}

/**
 * Applies `change` to the current recipe and to every recipe the history keeps (undo steps, redo steps, and the stacks a running
 * gesture can fall back to), and adds no step. A value the screen fills in later (pose boundaries once the detector answers, a
 * mask snapshot) must not be undone away with the user's step before it, and must not count as a step of its own. `change` must
 * return its input unchanged when there is nothing to fill in; when no recipe changes, the same history object comes back.
 * Gesture and step structure are left as they were.
 */
export function amendRecipe(history: RecipeHistory, change: (recipe: RetouchRecipe) => RetouchRecipe): RecipeHistory {
  const present = change(history.present);
  const past = amendAll(history.past, change);
  const future = amendAll(history.future, change);
  const rollback = history.rollback === null ? null : {
    past: amendAll(history.rollback.past, change), future: amendAll(history.rollback.future, change),
  };
  const same = present === history.present && past === history.past && future === history.future
    && (rollback === null ? history.rollback === null : rollback.past === history.rollback?.past && rollback.future === history.rollback?.future);
  return same ? history : { ...history, past, present, future, rollback };
}

/** Maps a stack, keeping the same array when no entry changed. */
function amendAll(stack: readonly RetouchRecipe[], change: (recipe: RetouchRecipe) => RetouchRecipe): readonly RetouchRecipe[] {
  const next = stack.map(change);
  return next.every((recipe, index) => recipe === stack[index]) ? stack : next;
}

/** True when Cmd+Z has a recipe step to take. */
export function canUndoRecipe(history: RecipeHistory): boolean {
  return history.past.length > 0;
}

/** True when Shift+Cmd+Z has a recipe step to take. */
export function canRedoRecipe(history: RecipeHistory): boolean {
  return history.future.length > 0;
}

/** True when there is nothing to undo and nothing to redo. */
export function isRecipeHistoryEmpty(history: RecipeHistory): boolean {
  return history.past.length === 0 && history.future.length === 0;
}

export function recipeUndoDepth(history: RecipeHistory): number {
  return history.past.length;
}

export function recipeRedoDepth(history: RecipeHistory): number {
  return history.future.length;
}

/** The same transitions as a reducer, for `useReducer`. */
export function recipeHistoryReducer(history: RecipeHistory, action: RecipeHistoryAction): RecipeHistory {
  switch (action.type) {
    case "push": return pushRecipe(history, action.recipe, action.gestureId);
    case "reset": return resetRecipe(history, action.recipe);
    case "undo": return undoRecipe(history);
    case "redo": return redoRecipe(history);
    case "endGesture": return endRecipeGesture(history);
    case "clear": return clearRecipeHistory(history, action.recipe);
    case "amend": return amendRecipe(history, action.change);
  }
}
