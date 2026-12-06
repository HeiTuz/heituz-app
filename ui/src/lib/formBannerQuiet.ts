import type { CanvasGraph } from "./basicImageCanvas";

/**
 * The canvas a built-in template just opened, as it was at that moment. The form banner's "same" means "a canvas the form can
 * take", which stays true through prompt or size edits, so the banner keeps quiet only while the graph is still this content in
 * this session. The first edit or a session change ends the quiet for good.
 */
export type FormBannerQuiet = { readonly sessionId: string; readonly contentKey: string };

/** What the user can change on the canvas: node kinds and data, and the wiring. Position, size and selection are left out. */
export function graphContentKey(canvas: CanvasGraph): string {
  return JSON.stringify([
    canvas.nodes.map((node) => [node.id, node.type ?? null, node.data]),
    canvas.edges.map((edge) => [edge.source, edge.sourceHandle ?? null, edge.target, edge.targetHandle ?? null]),
  ]);
}

export function quietOf(sessionId: string | null, canvas: CanvasGraph): FormBannerQuiet | null {
  return sessionId ? { sessionId, contentKey: graphContentKey(canvas) } : null;
}

/** True while the banner should stay quiet: same session, nothing edited since the template opened. */
export function quietHolds(quiet: FormBannerQuiet | null, sessionId: string | null, canvas: CanvasGraph): boolean {
  return quiet !== null && quiet.sessionId === sessionId && quiet.contentKey === graphContentKey(canvas);
}
