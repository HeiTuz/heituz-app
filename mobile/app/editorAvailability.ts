import { bodySliderAvailable } from "../../ui/src/lib/retouch/bodyAvailability";
import type { readPortraitInfo } from "./editModel";
import type { Field, Panel, Translator } from "./EditorFields";

type PortraitInfo = ReturnType<typeof readPortraitInfo> | undefined;

export function panelBlockedReason(panel: Panel, info: PortraitInfo, waiting: boolean, t: Translator): string {
  if (panel === "color") return "";
  if (waiting) return t("editor.waitingDetect");
  if (panel === "body") return info?.poses === 1 && info.faces === 1 ? "" : t("editor.needOneBody");
  return info?.faces ? "" : t("editor.needFace");
}

export function fieldBlockedReason(field: Field, panel: Panel, info: PortraitInfo, t: Translator): string {
  if (field.refused) return t(field.refused);
  if (panel !== "body" || field.key === "intensity") return "";
  if (!info?.boundaries && !field.basic) return t("editor.needFullBody");
  if (field.pose && !bodySliderAvailable(info?.pose, field.pose)) return t("editor.needJoint");
  if (field.key === "waistContour" && !info?.hasMask) return t("editor.needBodyOutline");
  return "";
}
