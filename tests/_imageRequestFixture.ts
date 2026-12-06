import { imageRequestParts } from "../lib/engine/request/imageBody.ts";

/**
 * The request the engine builds for one image node (lib/engine/request/imageBody.ts), from the node's own params and the
 * panel settings. The node canvas used to build this in the app; tests that pin its policy call the real builder.
 */
export function imageParts(
  params: Record<string, unknown> = {},
  settings: Record<string, unknown> = {},
) {
  const ctx = { config: { limits: { maxRefCount: 16 } } } as never;
  const node = { id: "n1", type: "image.generate", typeVersion: 1, params, ui: { x: 0, y: 0 } } as never;
  return imageRequestParts({
    ctx, node, sessionId: "s1", sessionData: {}, resultFileOf: () => null, references: [], elements: [], parentFromRun: false,
    workflow: { schema: "imggen2.workflow/1", nodes: [node], edges: [], exposed: [] } as never,
    settings: { provider: "oauth", model: "gpt-6-luna", size: "1024x1024", quality: "medium", format: "png", moderation: "low",
      webSearchEnabled: false, ...settings } as never,
  });
}
