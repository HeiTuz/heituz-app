import { customerModelLabel, isManagedProvider } from "./customerDisplay";
import { parseFalSize } from "../../../lib/fal/size";
import { lanePinsOneImage } from "./basicImageForm";
import { parseKieSize } from "../../../lib/kie/options";
import { imageOptionSupport } from "./imageOptionSupport";
import type { AppState } from "../store/storeTypes";
import { coreImageRequestModel } from "./coreSelection";
import { effectiveCoreGenerationMode } from "./coreGenerationMode";
import { effectiveReferenceLimit } from "./referenceLimits";
import { normalizeGenerationCount } from "./generationLimits";
import { getImageModelOptionsForProvider } from "./imageModels";

export type SummaryState = Pick<AppState, "provider" | "uiMode" | "imageModel" | "imageToolModel" | "quality" | "count" | "multimode" | "multimodeMaxImages" | "referenceImages" | "providerUrlReference" | "referenceLimit" | "videoModelSelected" | "videoResolution" | "videoAspectRatio" | "comfyWorkflow" | "comfyVideoWorkflow">;
export function summarySize(size: string): string {
  if (/^kie(?:-sunburst)?:/.test(size)) { const kie = parseKieSize(size); if (kie) return `${kie.aspect_ratio} · ${kie.resolution}`; }
  if (size.startsWith("fal:")) { const fal = parseFalSize(size); if (fal) return `${fal.ratio} · ${fal.tier}`; }
  if (size.startsWith("grok:")) return size.slice(5).replace(/:([^:]+)$/, " · $1");
  const match = /^(\d+)x(\d+)$/.exec(size);
  if (!match) return size;
  const width = Number(match[1]), height = Number(match[2]);
  if (!width || !height) return size;
  let a = width, b = height;
  while (b) { const remainder = a % b; a = b; b = remainder; }
  return `${width / a}:${height / a} · ${width}×${height}`;
}

/**
 * The model as the model select names it ("GPT-6.1 Sol"), so the line beside the button and the select say one name. Only a core
 * image model of this lane has a row to borrow from; everything else (video, ComfyUI, the image-tool pair, kie/fal's customer
 * names) keeps the summary's own text. The request id stays `model`, for the tooltip.
 */
function modelDisplayLabel(s: SummaryState, mode: ReturnType<typeof effectiveCoreGenerationMode>, shown: string | null | undefined): string | null | undefined {
  if (mode === "video" || s.provider === "comfy" || isManagedProvider(s.provider) || (s.provider === "api" && s.imageToolModel)) return shown;
  const row = getImageModelOptionsForProvider(s.provider)
    .find((option) => (option.providerHint === undefined || option.providerHint === s.provider) && option.value === s.imageModel);
  return row?.shortLabel ?? shown;
}

export function generationSummary(s: SummaryState, resolvedSize: string) {
  const mode = effectiveCoreGenerationMode(s);
  const dynamic = s.provider === "comfy";
  const model = mode === "video"
    ? s.provider === "comfy" ? s.comfyVideoWorkflow : s.videoModelSelected || null
    : s.provider === "api" && s.imageToolModel ? `${coreImageRequestModel(s)} / ${s.imageToolModel}` : coreImageRequestModel(s);
  const refs = s.providerUrlReference && mode !== "video" ? 0 : s.referenceImages.length;
  const limit = effectiveReferenceLimit({ provider: s.provider, serverLimit: s.referenceLimit, videoModelSelected: mode === "video" });
  const shown = isManagedProvider(s.provider) ? customerModelLabel(model) : model;
  return {
    model: shown, modelLabel: modelDisplayLabel(s, mode, shown), dynamic, refs, refsUnsupported: !dynamic && refs !== null && (limit === 0 || refs > limit),
    urlReference: !!s.providerUrlReference,
    size: mode === "video" ? `${s.videoAspectRatio} · ${s.videoResolution}` : imageOptionSupport(s.provider, s.imageModel, s.imageToolModel).has("size") ? summarySize(resolvedSize) : null,
    count: dynamic ? null : mode === "video" || lanePinsOneImage(s.provider) ? 1 : mode === "multimode" ? normalizeGenerationCount(s.multimodeMaxImages) : s.count,
    maximum: mode === "multimode",
  };
}
