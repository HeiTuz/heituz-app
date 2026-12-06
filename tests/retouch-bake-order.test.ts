import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DEFAULT_RECIPE, isRecipeNeutral, withColor } from "../ui/src/lib/retouch/recipe.ts";
import { runWithRetouchGuard } from "../ui/src/lib/retouch/applyGuard.ts";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const RETOUCH = "ui/src/components/canvas-mode/retouch";

describe("annotation bake order with the retouch panel open", () => {
  it("the bake renders from the image element, so an unapplied recipe is never part of it", () => {
    const session = read("ui/src/components/canvas-mode/useCanvasModeSession.ts");
    assert.match(session, /renderMergedCanvasImage\(\{ imageElement: imageElementRef\.current!/);
    assert.doesNotMatch(session, /renderFull|retouch/i);
  });

  it("an unapplied recipe asks before the bake, and a decline leaves the original and the recipe alone", async () => {
    const recipe = withColor(DEFAULT_RECIPE, { exposure: 0.5 });
    assert.equal(isRecipeNeutral(recipe), false);
    const calls: string[] = [];
    await runWithRetouchGuard({ retouchOpen: true, neutral: isRecipeNeutral(recipe),
      ask: async () => { calls.push("ask"); return false; }, run: async () => { calls.push("bake"); } });
    assert.deepEqual(calls, ["ask"]);
  });

  it("applying retouch changes the image key and resets the recipe, so the next bake starts from the applied version without a prompt", async () => {
    const hook = read(`${RETOUCH}/useCanvasRetouch.ts`);
    assert.match(hook, /\`\$\{image\?\.filename \?\? image\?\.url \?\? image\?\.image\}:\$\{image\?\.canvasMergedAt \?\? ""\}\`/);
    assert.match(hook, /useEffect\(resetAll, \[imageKey, resetAll\]\)/);
    const workspace = read("ui/src/components/canvas-mode/CanvasModeWorkspace.tsx");
    assert.match(workspace, /canvasSourceImageRef\.current = currentImage;\s*setCanvasVersionItem\(latestCanvasVersion\)/);
    const calls: string[] = [];
    await runWithRetouchGuard({ retouchOpen: true, neutral: isRecipeNeutral(DEFAULT_RECIPE),
      ask: async () => { calls.push("ask"); return false; }, run: async () => { calls.push("bake"); } });
    assert.deepEqual(calls, ["bake"]);
  });
});
