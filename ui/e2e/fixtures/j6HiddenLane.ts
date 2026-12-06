import type { Page } from "@playwright/test";

/**
 * Lanes the product build leaves out of the lane list unless they are the selected one (PRODUCT_EXCLUDED_LANES in
 * ui/src/lib/modelRowChips.ts), by the name their row carries, with the model the app picks for the lane when nothing is
 * remembered for it (`defaults` in ui/src/lib/coreSelection.ts). The journeys run on the product ui/dist, so these rows cannot be
 * clicked there.
 */
export const PRODUCT_HIDDEN_LANES: Readonly<Record<string, { lane: string; model?: string }>> = {
  "GPT API": { lane: "api" },
  "xAI API": { lane: "grok-api", model: "grok-imagine-image-2.0" },
  agy: { lane: "agy", model: "nano-banana-2" },
  "Gem API": { lane: "gemini-api", model: "nano-banana-pro" },
  Atlas: { lane: "atlascloud", model: "openai/gpt-image-2/text-to-image" },
  MiniMax: { lane: "minimax", model: "image-01" },
  NovelAI: { lane: "nai", model: "nai-diffusion-5-full" },
  ComfyUI: { lane: "comfy" },
};

/**
 * Switches to a lane the list does not show the way the app switches between tabs: the selection keys are written as
 * `setCoreProviderSelection` would write them for a lane with this remembered choice, then the `storage` event the app already
 * listens to (App.tsx) is dispatched, and the store re-reads them (`syncFromStorage`). Nothing reloads, so the drafts, the
 * toasts and the error cards that the specs check across a switch stay. What this does not run is the list's change handler
 * (`changeProvider`) and the memory write for the lane being left.
 */
export async function switchToHiddenLane(page: Page, label: string): Promise<void> {
  const target = PRODUCT_HIDDEN_LANES[label];
  await page.evaluate(({ lane, model }) => {
    const read = (key: string) => { try { return JSON.parse(localStorage.getItem(key) ?? "null"); } catch { return null; } };
    const defaultsKey = "imggen2.generationDefaults";
    const envelope = read("imggen2.coreSelectionMemory.v1");
    const remembered = envelope?.version === 1 ? envelope.lanes?.[lane] : undefined;
    const comfy = lane === "comfy";
    localStorage.setItem(defaultsKey, JSON.stringify({
      ...read(defaultsKey), provider: lane,
      comfyWorkflow: comfy ? remembered?.image ?? null : null,
      comfyVideoWorkflow: comfy && remembered?.kind === "video" ? remembered.video ?? null : null,
    }));
    const imageModel = remembered?.image ?? model;
    if (!comfy && imageModel) localStorage.setItem("imggen2.imageModel", imageModel);
    localStorage.setItem("imggen2.videoDefaults", JSON.stringify({
      ...read("imggen2.videoDefaults"), model: !comfy && remembered?.kind === "video" ? remembered.video ?? false : false,
    }));
    window.dispatchEvent(new StorageEvent("storage", { key: defaultsKey }));
  }, target);
}
