import { t } from "../i18n";
import type { VideoNodeFailure } from "./grokVideoNode";

/** The sentence shown on a Grok Video node (and in a toast) for what keeps it from running. */
export function videoFailureText(reason: VideoNodeFailure, slot?: number): string {
  const img = slot === undefined ? "img1" : `img${slot}`;
  switch (reason) {
    case "prompt": return t("videoNode.fail.prompt");
    case "promptSource": return t("videoNode.fail.promptSource");
    case "stylingSource": return t("videoNode.fail.stylingSource");
    case "mpwNotRun": return t("videoNode.fail.mpwNotRun");
    case "imageMissing": return t("videoNode.fail.imageMissing", { slot: img });
    case "splitNotRun": return t("videoNode.fail.splitNotRun", { slot: img });
    case "pickNotReady": return t("videoNode.fail.pickNotReady", { slot: img });
    case "notImage": return t("videoNode.fail.notImage", { slot: img });
    case "batchOutput": return t("videoNode.fail.batchOutput", { slot: img });
    case "elementMissing": return t("videoNode.fail.elementMissing", { slot: img });
    case "elementUnresolved": return t("videoNode.fail.elementUnresolved", { slot: img });
    case "mixedInputs": return t("videoNode.fail.mixedInputs");
    case "videoOutput": return t("videoNode.fail.videoOutput");
    case "resolution": return t("videoNode.fail.resolution");
    case "aspectRatio": return t("videoNode.fail.aspectRatio");
    case "duration": return t("videoNode.fail.duration");
    case "imageRole": return t("videoNode.fail.imageRole");
    case "startFrameCount": return t("videoNode.fail.startFrameCount");
    case "referenceCount": return t("videoNode.fail.referenceCount");
    case "referenceResolution": return t("videoNode.fail.referenceResolution");
  }
}
