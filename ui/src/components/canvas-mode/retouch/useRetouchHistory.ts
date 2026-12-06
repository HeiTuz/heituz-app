import { useCallback, useMemo, useReducer, useRef, type Dispatch, type SetStateAction } from "react";
import type { RetouchRecipe } from "../../../lib/retouch/recipe";
import { canRedoRecipe, canUndoRecipe, createRecipeHistory } from "../../../lib/retouch/recipeHistory";
import { nextGestureId, retouchHistoryReducer } from "./retouchHistoryModel";
import type { RetouchGestureApi } from "./retouchGesture";

/**
 * The retouch recipe with undo and redo. `setRecipe` keeps the shape of a state setter: a change made between begin() and end()
 * is one step, any other call is a step of its own. Values the screen fills in by itself go through `amend`, which makes no step.
 */
export function useRetouchHistory(initial: RetouchRecipe) {
  const [history, dispatch] = useReducer(retouchHistoryReducer, initial, (recipe) => createRecipeHistory(recipe));
  const gestureRef = useRef<string | null>(null);
  const counter = useRef(0);

  const setRecipe = useCallback<Dispatch<SetStateAction<RetouchRecipe>>>((next) => {
    dispatch({ type: "update", next, gestureId: gestureRef.current });
  }, []);
  const gesture = useMemo<RetouchGestureApi>(() => ({
    begin() {
      counter.current += 1;
      gestureRef.current = nextGestureId(counter.current);
    },
    end() {
      if (gestureRef.current === null) return;
      gestureRef.current = null;
      dispatch({ type: "endGesture" });
    },
  }), []);
  const amend = useCallback((change: (recipe: RetouchRecipe) => RetouchRecipe) => dispatch({ type: "amend", change }), []);
  const resetWith = useCallback((make: (recipe: RetouchRecipe) => RetouchRecipe) => dispatch({ type: "resetWith", make }), []);
  /** A new image or a closed panel: a fresh baseline and no steps. */
  const clear = useCallback((recipe: RetouchRecipe) => {
    gestureRef.current = null;
    dispatch({ type: "clear", recipe });
  }, []);
  const undo = useCallback(() => { gestureRef.current = null; dispatch({ type: "undo" }); }, []);
  const redo = useCallback(() => { gestureRef.current = null; dispatch({ type: "redo" }); }, []);

  return {
    recipe: history.present, setRecipe, amend, resetWith, clear, undo, redo, gesture,
    canUndo: canUndoRecipe(history), canRedo: canRedoRecipe(history),
  };
}
