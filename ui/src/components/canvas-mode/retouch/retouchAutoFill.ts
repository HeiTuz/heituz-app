import type { BodyAdjustment } from "../../../lib/retouch/bodyWarp";
import type { RetouchRecipe } from "../../../lib/retouch/recipe";
import { semanticDigest, semanticHasData, type buildSemanticSnapshot } from "../../../lib/retouch/semanticMask";

type SemanticSnapshot = NonNullable<ReturnType<typeof buildSemanticSnapshot>>;

/**
 * Values the screen fills in once a detection answers. They go through the history's amend, not as a step: the user did not
 * do them, so Cmd+Z must not take them back. Each returns its input when there is nothing to fill in.
 */

/** Semantic masks added before the detector answered get their data. */
export function withSemanticSnapshot(recipe: RetouchRecipe, snapshot: SemanticSnapshot): RetouchRecipe {
  if (!recipe.locals.some((local) => local.mask.type === "semantic" && !semanticHasData(local.mask.data))) return recipe;
  return {
    ...recipe,
    locals: recipe.locals.map((local) => (local.mask.type === "semantic" && !semanticHasData(local.mask.data)
      ? { ...local, mask: { ...local.mask, data: snapshot.data, presence: snapshot.presence, digest: semanticDigest(snapshot.data) } } : local)),
  };
}

/** Pose boundaries (neck, waist, feet) fill in until the user moves one by hand. */
export function withPoseBoundaries(recipe: RetouchRecipe, boundaries: Pick<BodyAdjustment, "neck" | "waist" | "feet">): RetouchRecipe {
  if (recipe.body.manual) return recipe;
  const { neck, waist, feet } = recipe.body;
  if (neck === boundaries.neck && waist === boundaries.waist && feet === boundaries.feet) return recipe;
  return { ...recipe, body: { ...recipe.body, ...boundaries } };
}
