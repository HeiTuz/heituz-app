import type { SetStateAction } from "react";
import type { RetouchRecipe } from "../../../lib/retouch/recipe";
import {
  pushRecipe, recipeHistoryReducer, resetRecipe, type RecipeHistory, type RecipeHistoryAction,
} from "../../../lib/retouch/recipeHistory";

/**
 * What the panel asks of the history on top of the plain transitions: an update is a function of the recipe at the time it is
 * applied (a slider callback is written against the latest recipe, not the one it was rendered with), and a user reset is
 * computed from the current recipe too.
 */
export type RetouchHistoryAction =
  | RecipeHistoryAction
  | { type: "update"; next: SetStateAction<RetouchRecipe>; gestureId: string | null }
  | { type: "resetWith"; make: (recipe: RetouchRecipe) => RetouchRecipe };

export function retouchHistoryReducer(history: RecipeHistory, action: RetouchHistoryAction): RecipeHistory {
  switch (action.type) {
    case "update": {
      const next = typeof action.next === "function" ? action.next(history.present) : action.next;
      return pushRecipe(history, next, action.gestureId);
    }
    case "resetWith": return resetRecipe(history, action.make(history.present));
    default: return recipeHistoryReducer(history, action);
  }
}

/** The ids a gesture gets: unique per begin(), so two gestures never fold into one step. */
export function nextGestureId(counter: number): string {
  return `retouch-gesture-${counter}`;
}
