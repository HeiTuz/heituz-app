import { t } from "../i18n";
import { LAYERS_MAX_IMAGES_MAX, LAYERS_MAX_IMAGES_MIN, LAYERS_PROMPT_MAX, layersErrorKind } from "./layers";

/** A reason a layers node was not sent that the app found itself, before the server was asked. Stored in `split.code` next to the server's own codes. */
export const LAYERS_NODE_LOCAL_CODES = ["NODE_SOURCE_NONE", "NODE_SOURCE_EMPTY", "NODE_SOURCE_UNSUPPORTED", "NODE_ESTIMATE_FAILED", "NODE_NOT_SAVED"] as const;
export type LayersNodeLocalCode = (typeof LAYERS_NODE_LOCAL_CODES)[number];

/**
 * The sentence for what a layers node says went wrong: the app's own reasons first, then the server's codes by the kind the layers panel
 * already words (one sentence per kind, so the node and the panel say the same thing). A code with no sentence reads as the general failure.
 */
export function layersNodeFailureText(code: string | null | undefined): string {
  switch (code) {
    case "NODE_SOURCE_NONE": return t("layersNode.fail.sourceNone");
    case "NODE_SOURCE_EMPTY": return t("layersNode.fail.sourceEmpty");
    case "NODE_SOURCE_UNSUPPORTED": return t("layersNode.fail.sourceUnsupported");
    case "NODE_ESTIMATE_FAILED": return t("layersNode.fail.estimate");
    case "NODE_NOT_SAVED": return t("layersNode.fail.notSaved");
    default: break;
  }
  switch (layersErrorKind(code ? { code } : null)) {
    case "notConfigured": return t("layers.errors.notConfigured");
    case "prompt": return t("layers.errors.prompt", { max: String(LAYERS_PROMPT_MAX) });
    case "bbox": return t("layers.errors.bbox");
    case "size": return t("layers.errors.size");
    case "maxImages": return t("layers.errors.maxImages", { min: String(LAYERS_MAX_IMAGES_MIN), max: String(LAYERS_MAX_IMAGES_MAX) });
    case "source": return t("layers.errors.source");
    case "format": return t("layers.errors.format");
    case "tooLarge": return t("layers.errors.tooLarge");
    case "dimensions": return t("layers.errors.dimensions");
    case "taskFailed": return t("layers.errors.taskFailed");
    case "spendCap": return t("layers.errors.spendCap");
    case "noPrice": return t("layers.errors.noPrice");
    case "busy": return t("layers.errors.busy");
    case "canceled": return t("layers.errors.canceled");
    case "doubt": return t("layers.errors.doubt");
    default: return t("layers.errors.other");
  }
}
