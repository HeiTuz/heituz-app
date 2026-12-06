/**
 * Port types of the `imggen2.workflow/1` contract.
 *
 * Deliberately smaller than the canvas vocabulary in ui/src/lib/nodeCompatibility.ts
 * (prompt, image, images, video, mask, element-refs, ...): the workflow file only
 * carries what the engine can plan and hash today. Everything here is plain data so
 * the module can load in the renderer, the server and a future cloud worker.
 */
export const PORT_TYPES = ["text", "image", "image[]", "video"] as const;
export type PortType = (typeof PORT_TYPES)[number];

/**
 * A single `image` may feed an `image[]` port (the port collects its edges);
 * a collection never narrows back to one image, and text only meets text.
 */
export function canConnectPortTypes(output: PortType, input: PortType): boolean {
  if (output === input) return true;
  return output === "image" && input === "image[]";
}
