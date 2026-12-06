/**
 * The sidecar a layer decomposition really commits for one of its files (lib/layersPipeline.ts `toResultItem`): `kind` is
 * "layer-decomposition", the role and stacking order are in `layer`, and `derivedFrom` names the picture it was made from. A test
 * that stands in for a layers result writes this, so a reader that depends on the shape (the history list's `layer`) is exercised
 * by the shape the app writes and not by a stand-in that no commit produces.
 */
/**
 * Which lane produced the stand-in result. KIE made every decomposition before the move to fal, and those files are still in libraries, so both stay
 * covered: the provenance check reads the sidecar's shape and the ledger, never the provider.
 */
export type LayersFixtureLane = "kie" | "fal";
export const LAYERS_FIXTURE_MODELS: Record<LayersFixtureLane, { provider: string; model: string }> = {
  kie: { provider: "kie", model: "seedream/5-5-layer-decomposition" },
  fal: { provider: "fal", model: "seedream-5-5-layers" },
};
export function layerSidecarMeta(position: number, source = "src.png", lane: LayersFixtureLane = "kie"): Record<string, unknown> {
  return {
    kind: "layer-decomposition", ...LAYERS_FIXTURE_MODELS[lane], derivedFrom: source,
    sequenceIndex: position + 1, sequenceStatus: "complete",
    layer: { role: position === 0 ? "base" : "layer", zIndex: position, sourceFilename: source, maxImages: 10, requestedSize: "auto", textRecognition: false },
  };
}
