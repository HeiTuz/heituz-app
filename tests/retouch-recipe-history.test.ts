import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_RECIPE, withColor, readRecipe, type RetouchRecipe } from "../ui/src/lib/retouch/recipe.ts";
import {
  DEFAULT_HISTORY_LIMIT,
  amendRecipe,
  canRedoRecipe,
  canUndoRecipe,
  clearRecipeHistory,
  createRecipeHistory,
  endRecipeGesture,
  isRecipeHistoryEmpty,
  pushRecipe,
  recipeHistoryReducer,
  recipeRedoDepth,
  recipeUndoDepth,
  recipesEqual,
  redoRecipe,
  resetRecipe,
  undoRecipe,
  type RecipeHistory,
} from "../ui/src/lib/retouch/recipeHistory.ts";

const exposure = (value: number): RetouchRecipe => withColor(DEFAULT_RECIPE, { exposure: value });

function pushAll(history: RecipeHistory, values: number[], gestureId?: string): RecipeHistory {
  return values.reduce((state, value) => pushRecipe(state, exposure(value), gestureId), history);
}

describe("recipe history: push and undo", () => {
  it("starts empty with nothing to undo or redo", () => {
    const history = createRecipeHistory(DEFAULT_RECIPE);
    assert.equal(history.present, DEFAULT_RECIPE);
    assert.equal(canUndoRecipe(history), false);
    assert.equal(canRedoRecipe(history), false);
    assert.equal(isRecipeHistoryEmpty(history), true);
    assert.equal(history.limit, DEFAULT_HISTORY_LIMIT);
  });

  it("opens one step per push without a gesture id and undoes them in order", () => {
    let history = pushAll(createRecipeHistory(DEFAULT_RECIPE), [10, 20, 30]);
    assert.equal(recipeUndoDepth(history), 3);
    assert.equal(history.present.color.exposure, 30);
    history = undoRecipe(history);
    assert.equal(history.present.color.exposure, 20);
    history = undoRecipe(history);
    assert.equal(history.present.color.exposure, 10);
    history = undoRecipe(history);
    assert.equal(history.present, DEFAULT_RECIPE);
    assert.equal(canUndoRecipe(history), false);
  });

  it("returns the same object for an undo or redo that has nothing to do", () => {
    const fresh = createRecipeHistory(DEFAULT_RECIPE);
    assert.equal(undoRecipe(fresh), fresh);
    assert.equal(redoRecipe(fresh), fresh);
  });

  it("does not change an earlier history when a later one is derived", () => {
    const before = pushAll(createRecipeHistory(DEFAULT_RECIPE), [10]);
    const snapshot = JSON.stringify(before);
    pushRecipe(before, exposure(20));
    undoRecipe(before);
    resetRecipe(before, DEFAULT_RECIPE);
    assert.equal(JSON.stringify(before), snapshot);
  });
});

describe("recipe history: gestures", () => {
  it("folds pushes with the same gesture id into one step", () => {
    const history = pushAll(createRecipeHistory(DEFAULT_RECIPE), [5, 10, 15, 20], "drag-1");
    assert.equal(recipeUndoDepth(history), 1);
    assert.equal(history.present.color.exposure, 20);
    assert.equal(undoRecipe(history).present, DEFAULT_RECIPE);
  });

  it("keeps different gesture ids as separate steps", () => {
    let history = pushAll(createRecipeHistory(DEFAULT_RECIPE), [5, 10], "drag-1");
    history = pushAll(history, [30, 40], "drag-2");
    assert.equal(recipeUndoDepth(history), 2);
    history = undoRecipe(history);
    assert.equal(history.present.color.exposure, 10);
    history = undoRecipe(history);
    assert.equal(history.present, DEFAULT_RECIPE);
  });

  it("opens a new step for a push with no gesture id even right after a gesture", () => {
    let history = pushAll(createRecipeHistory(DEFAULT_RECIPE), [5, 10], "drag-1");
    history = pushRecipe(history, exposure(50));
    assert.equal(recipeUndoDepth(history), 2);
  });

  it("starts a new step when a gesture id is reused after endRecipeGesture", () => {
    let history = pushAll(createRecipeHistory(DEFAULT_RECIPE), [5], "g");
    history = endRecipeGesture(history);
    history = pushAll(history, [10], "g");
    assert.equal(recipeUndoDepth(history), 2);
  });

  it("starts a new step when a gesture id is reused after an undo and a redo", () => {
    let history = pushAll(createRecipeHistory(DEFAULT_RECIPE), [5], "g");
    history = redoRecipe(undoRecipe(history));
    history = pushAll(history, [10], "g");
    assert.equal(recipeUndoDepth(history), 2);
    assert.equal(undoRecipe(history).present.color.exposure, 5);
  });

  it("drops the step of a gesture that ends where it began", () => {
    let history = pushAll(createRecipeHistory(DEFAULT_RECIPE), [20], "drag");
    history = pushRecipe(history, DEFAULT_RECIPE, "drag");
    assert.equal(recipeUndoDepth(history), 0);
    assert.equal(history.present, DEFAULT_RECIPE);
    // the gesture is over: its next push opens a step again and then folds
    history = pushAll(history, [7, 9], "drag");
    assert.equal(recipeUndoDepth(history), 1);
  });

  it("drops only the gesture's own step and keeps the earlier ones", () => {
    let history = pushAll(createRecipeHistory(DEFAULT_RECIPE), [10]);
    history = pushAll(history, [20, 10], "drag");
    assert.equal(recipeUndoDepth(history), 1);
    assert.equal(history.present.color.exposure, 10);
    history = pushAll(history, [30], "drag");
    assert.equal(recipeUndoDepth(history), 2);
  });
});

describe("recipe history: a gesture that nets to zero changes nothing", () => {
  const undoAll = (start: RecipeHistory): number[] => {
    const seen: number[] = [];
    let history = start;
    while (canUndoRecipe(history)) {
      history = undoRecipe(history);
      seen.push(history.present.color.exposure);
    }
    return seen;
  };

  it("keeps the oldest step the limit would have cut when the gesture returns to its start", () => {
    // limit 2: past=[baseline, 1], present=2. Dragging to 3 and back to 2 must not cost the baseline.
    const full = pushAll(createRecipeHistory(DEFAULT_RECIPE, 2), [1, 2]);
    assert.equal(recipeUndoDepth(full), 2);
    let history = pushAll(full, [3], "drag");
    assert.equal(recipeUndoDepth(history), 2);
    history = pushAll(history, [2], "drag");
    assert.equal(recipeUndoDepth(history), 2);
    assert.deepEqual(history.past, full.past);
    assert.equal(history.gesture, null);
    assert.deepEqual(undoAll(history), [1, 0]);
  });

  it("keeps the redo stack when the gesture returns to its start", () => {
    const undone = undoRecipe(pushAll(createRecipeHistory(DEFAULT_RECIPE), [1]));
    assert.equal(recipeRedoDepth(undone), 1);
    let history = pushAll(undone, [5, 9], "drag");
    assert.equal(recipeRedoDepth(history), 0);
    history = pushRecipe(history, DEFAULT_RECIPE, "drag");
    assert.equal(recipeRedoDepth(history), 1);
    assert.equal(recipeUndoDepth(history), 0);
    assert.equal(redoRecipe(history).present.color.exposure, 1);
  });

  it("still clears redo and cuts the oldest step once the gesture ends somewhere else", () => {
    const undone = undoRecipe(pushAll(createRecipeHistory(DEFAULT_RECIPE, 2), [1, 2, 3]));
    const history = pushAll(undone, [7, 8], "drag");
    assert.equal(recipeRedoDepth(history), 0);
    assert.equal(recipeUndoDepth(history), 2);
    assert.deepEqual(undoAll(history), [2, 1]);
  });

  it("does not restore a stack for a push without a gesture id or after the gesture ended", () => {
    const full = pushAll(createRecipeHistory(DEFAULT_RECIPE, 2), [1, 2]);
    const plain = pushRecipe(full, exposure(3));
    assert.equal(plain.rollback, null);
    assert.equal(pushRecipe(plain, exposure(2)).past.length, 2);
    const ended = endRecipeGesture(pushAll(full, [3], "drag"));
    assert.equal(ended.rollback, null);
    assert.equal(recipeUndoDepth(pushRecipe(ended, exposure(2), "drag")), 2);
    assert.deepEqual(undoAll(pushRecipe(ended, exposure(2), "drag")), [3, 2]);
  });
});

describe("recipe history: equal recipes", () => {
  it("adds no step and returns the same object for the current recipe", () => {
    const history = pushAll(createRecipeHistory(DEFAULT_RECIPE), [10]);
    assert.equal(pushRecipe(history, exposure(10)), history);
    assert.equal(pushRecipe(history, exposure(10), "g"), history);
  });

  it("compares recipes structurally, not by reference", () => {
    const saved = readRecipe(JSON.parse(JSON.stringify(readRecipe({}))));
    const history = createRecipeHistory(readRecipe({}));
    assert.notEqual(saved, history.present);
    assert.equal(pushRecipe(history, saved), history);
    const changed = withColor(DEFAULT_RECIPE, { tint: 1 });
    assert.equal(recipesEqual(DEFAULT_RECIPE, changed), false);
    assert.equal(recipesEqual(changed, withColor(DEFAULT_RECIPE, { tint: 1 })), true);
  });

  it("sees a change deep inside nested arrays and objects", () => {
    const a = { ...DEFAULT_RECIPE, brush: [{ x: 1 }] } as unknown as RetouchRecipe;
    const b = { ...DEFAULT_RECIPE, brush: [{ x: 2 }] } as unknown as RetouchRecipe;
    const c = { ...DEFAULT_RECIPE, brush: [{ x: 1 }, { x: 1 }] } as unknown as RetouchRecipe;
    assert.equal(recipesEqual(a, b), false);
    assert.equal(recipesEqual(a, c), false);
    assert.equal(recipesEqual(a, { ...a, brush: [{ x: 1 }] } as unknown as RetouchRecipe), true);
  });

  it("treats a key holding undefined like a missing key and NaN like NaN", () => {
    const a = { ...DEFAULT_RECIPE, extra: undefined } as unknown as RetouchRecipe;
    assert.equal(recipesEqual(a, DEFAULT_RECIPE), true);
    assert.equal(recipesEqual(exposure(Number.NaN), exposure(Number.NaN)), true);
  });
});

describe("recipe history: limit", () => {
  it("drops the oldest step once the limit is exceeded", () => {
    const limit = 3;
    let history = createRecipeHistory(DEFAULT_RECIPE, limit);
    history = pushAll(history, [1, 2, 3, 4, 5]);
    assert.equal(recipeUndoDepth(history), limit);
    const seen: number[] = [];
    while (canUndoRecipe(history)) {
      history = undoRecipe(history);
      seen.push(history.present.color.exposure);
    }
    // the baseline and the first push fell off: the oldest reachable recipe is exposure 2
    assert.deepEqual(seen, [4, 3, 2]);
  });

  it("does not count folded pushes against the limit", () => {
    const history = pushAll(createRecipeHistory(DEFAULT_RECIPE, 2), [1, 2, 3, 4, 5, 6], "drag");
    assert.equal(recipeUndoDepth(history), 1);
    assert.equal(undoRecipe(history).present, DEFAULT_RECIPE);
  });

  it("keeps redo working after the oldest step was dropped", () => {
    let history = pushAll(createRecipeHistory(DEFAULT_RECIPE, 2), [1, 2, 3]);
    history = undoRecipe(undoRecipe(history));
    assert.equal(history.present.color.exposure, 1);
    history = redoRecipe(redoRecipe(history));
    assert.equal(history.present.color.exposure, 3);
  });

  it("rejects a limit that is not a positive integer", () => {
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(() => createRecipeHistory(DEFAULT_RECIPE, bad), RangeError);
    }
    assert.doesNotThrow(() => createRecipeHistory(DEFAULT_RECIPE, 1));
  });
});

describe("recipe history: redo", () => {
  it("redoes undone steps and reports the depths", () => {
    let history = pushAll(createRecipeHistory(DEFAULT_RECIPE), [10, 20, 30]);
    history = undoRecipe(undoRecipe(history));
    assert.equal(recipeUndoDepth(history), 1);
    assert.equal(recipeRedoDepth(history), 2);
    assert.equal(canRedoRecipe(history), true);
    assert.equal(isRecipeHistoryEmpty(history), false);
    history = redoRecipe(history);
    assert.equal(history.present.color.exposure, 20);
    history = redoRecipe(history);
    assert.equal(history.present.color.exposure, 30);
    assert.equal(canRedoRecipe(history), false);
  });

  it("clears the redo stack on a new push, folded or not", () => {
    const undone = undoRecipe(pushAll(createRecipeHistory(DEFAULT_RECIPE), [10, 20]));
    assert.equal(recipeRedoDepth(pushRecipe(undone, exposure(99))), 0);
    assert.equal(recipeRedoDepth(pushRecipe(undone, exposure(99), "g")), 0);
  });

  it("keeps the redo stack when the pushed recipe equals the current one", () => {
    const undone = undoRecipe(pushAll(createRecipeHistory(DEFAULT_RECIPE), [10, 20]));
    assert.equal(recipeRedoDepth(pushRecipe(undone, exposure(10))), 1);
  });
});

describe("recipe history: reset", () => {
  it("records an initialisation as one undoable step", () => {
    let history = pushAll(createRecipeHistory(DEFAULT_RECIPE), [10, 20]);
    history = resetRecipe(history, DEFAULT_RECIPE);
    assert.equal(history.present, DEFAULT_RECIPE);
    assert.equal(recipeUndoDepth(history), 3);
    history = undoRecipe(history);
    assert.equal(history.present.color.exposure, 20);
    history = redoRecipe(history);
    assert.equal(history.present, DEFAULT_RECIPE);
  });

  it("does not merge with the gesture before it or the one after it", () => {
    let history = pushAll(createRecipeHistory(DEFAULT_RECIPE), [10, 20], "drag-1");
    history = resetRecipe(history, DEFAULT_RECIPE);
    history = pushAll(history, [5, 6], "drag-1");
    assert.equal(recipeUndoDepth(history), 3);
    history = undoRecipe(history);
    assert.equal(history.present, DEFAULT_RECIPE);
    history = undoRecipe(history);
    assert.equal(history.present.color.exposure, 20);
  });

  it("adds nothing when the recipe is already the reset target", () => {
    const history = createRecipeHistory(DEFAULT_RECIPE);
    assert.equal(resetRecipe(history, DEFAULT_RECIPE), history);
  });

  it("clears the redo stack like any other change", () => {
    const undone = undoRecipe(pushAll(createRecipeHistory(DEFAULT_RECIPE), [10, 20]));
    assert.equal(recipeRedoDepth(resetRecipe(undone, DEFAULT_RECIPE)), 0);
  });
});

describe("recipe history: clear and reducer", () => {
  it("clearRecipeHistory starts over from a new baseline and keeps the limit", () => {
    const used = pushAll(createRecipeHistory(DEFAULT_RECIPE, 7), [1, 2]);
    const cleared = clearRecipeHistory(used, exposure(40));
    assert.equal(cleared.limit, 7);
    assert.equal(cleared.present.color.exposure, 40);
    assert.equal(isRecipeHistoryEmpty(cleared), true);
  });

  it("the reducer applies each action like the named function", () => {
    let history = createRecipeHistory(DEFAULT_RECIPE);
    history = recipeHistoryReducer(history, { type: "push", recipe: exposure(10), gestureId: "g" });
    history = recipeHistoryReducer(history, { type: "push", recipe: exposure(20), gestureId: "g" });
    assert.equal(recipeUndoDepth(history), 1);
    history = recipeHistoryReducer(history, { type: "endGesture" });
    history = recipeHistoryReducer(history, { type: "push", recipe: exposure(30), gestureId: "g" });
    assert.equal(recipeUndoDepth(history), 2);
    history = recipeHistoryReducer(history, { type: "undo" });
    assert.equal(history.present.color.exposure, 20);
    history = recipeHistoryReducer(history, { type: "redo" });
    assert.equal(history.present.color.exposure, 30);
    history = recipeHistoryReducer(history, { type: "reset", recipe: DEFAULT_RECIPE });
    assert.equal(history.present, DEFAULT_RECIPE);
    history = recipeHistoryReducer(history, { type: "clear", recipe: exposure(1) });
    assert.equal(isRecipeHistoryEmpty(history), true);
  });
});

describe("recipe history: amend", () => {
  const boundaries = (neck: number) => (recipe: RetouchRecipe): RetouchRecipe => (recipe.body.manual || recipe.body.neck === neck ? recipe : { ...recipe, body: { ...recipe.body, neck } });

  it("changes the current recipe and every kept one without adding or removing a step", () => {
    let history = pushAll(createRecipeHistory(DEFAULT_RECIPE), [10, 20, 30]);
    history = undoRecipe(history);
    const amended = amendRecipe(history, boundaries(0.31));
    assert.equal(recipeUndoDepth(amended), recipeUndoDepth(history));
    assert.equal(recipeRedoDepth(amended), recipeRedoDepth(history));
    assert.equal(amended.present.body.neck, 0.31);
    assert.ok([...amended.past, ...amended.future].every((recipe) => recipe.body.neck === 0.31));
    // The user's own values are untouched.
    assert.equal(amended.present.color.exposure, 20);
    assert.equal(undoRecipe(amended).present.color.exposure, 10);
  });

  it("returns the same history when nothing needs filling in, and leaves a manual recipe alone", () => {
    const history = pushAll(createRecipeHistory(DEFAULT_RECIPE), [10, 20]);
    assert.equal(amendRecipe(history, (recipe) => recipe), history);
    const filled = amendRecipe(history, boundaries(0.31));
    assert.equal(amendRecipe(filled, boundaries(0.31)), filled);
    const manual = pushRecipe(createRecipeHistory(DEFAULT_RECIPE), { ...DEFAULT_RECIPE, body: { ...DEFAULT_RECIPE.body, manual: true } });
    assert.equal(amendRecipe(manual, boundaries(0.31)).present.body.neck, DEFAULT_RECIPE.body.neck);
  });

  it("fixes up the stacks a running gesture folds back to, so a net-zero gesture still leaves nothing behind", () => {
    let history = pushAll(createRecipeHistory(DEFAULT_RECIPE), [10], "drag");
    history = amendRecipe(history, boundaries(0.31));
    history = pushRecipe(history, withColor(history.present, { exposure: 0 }), "drag");
    // Back to the starting values (with the filled-in boundary): the gesture leaves no step.
    assert.equal(recipeUndoDepth(history), 0);
    assert.equal(history.present.body.neck, 0.31);
  });

  it("goes through the reducer too", () => {
    const history = recipeHistoryReducer(createRecipeHistory(DEFAULT_RECIPE), { type: "amend", change: boundaries(0.31) });
    assert.equal(history.present.body.neck, 0.31);
    assert.equal(canUndoRecipe(history), false);
  });
});
