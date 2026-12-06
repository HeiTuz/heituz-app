import type { ImageNodeData } from "../../store/storeTypes";
import { getImageModelShortLabel } from "../../lib/imageModels";
import { customerErrorMessage } from "../../lib/customerDisplay";
import { formatReasoningLabel } from "../../lib/reasoning";
import { isVideoUrl } from "../../lib/videoMedia";
import { buildProvenanceView } from "../../lib/provenance";
import { refusalMessageKey } from "../../lib/nodeErrorInfo";
import type { StatusTone } from "../ui";

type Translate = (key: string, vars?: Record<string, string | number>) => string;

/**
 * The node status line already carries elapsed time, video params and the model, so
 * provenance contributes just the derivation kind rather than a separate chip.
 */
function derivationOf(d: ImageNodeData, t: (key: string) => string): string | null {
  const view = buildProvenanceView({
    model: d.resultExecution?.result.model ?? d.model,
    provider: d.provider,
    mediaType: isVideoUrl(d.imageUrl) ? "video" : "image",
    videoContinuity: d.videoContinuity,
  });
  return view.derivation ? t(`provenance.${view.derivation}`) : null;
}

/** The one line a node says about itself: its state, and for a finished node the time, the model and how it was derived. */
export function nodeStatusLabel(d: ImageNodeData, t: Translate, managed: boolean): string {
  switch (d.status) {
    case "empty":
      return t("node.empty");
    case "pending":
      return t("node.pending");
    case "reconciling":
      return d.pendingPhase
        ? t("node.reconcilingPhase", { phase: d.pendingPhase })
        : t("node.reconciling");
    case "ready":
      return [
        d.webSearchCalls
          ? t("node.readyWithSearch", {
            elapsed: d.elapsed ?? "?",
            searches: d.webSearchCalls,
          })
          : t("node.ready", { elapsed: d.elapsed ?? "?" }),
        d.video?.duration ? `${d.video.duration}s` : null,
        d.video?.resolution ?? null,
        d.video?.aspectRatio ?? null,
        formatReasoningLabel(d.reasoningEffort),
        // `provider` is a declared field on ImageNodeData, so the old escape-hatch
        // cast here was hiding a type that already existed.
        getImageModelShortLabel(d.resultExecution?.result.model??d.model, d.resultExecution?.result.provider??d.provider),
        // How this node was derived (i2v / v2v / ...). The model label above only
        // works again because the video path stopped writing `model: null`.
        derivationOf(d, t),
      ].filter(Boolean).join(" · ");
    case "stale":
      return d.error
        ? t("node.staleWithError", { error: customerErrorMessage(d.error, d.pendingRequestId ?? d.recoveryRequestId, managed) })
        : t("node.stale");
    case "asset-missing":
      return d.error
        ? t("node.assetMissingWithError", { error: customerErrorMessage(d.error, d.pendingRequestId ?? d.recoveryRequestId, managed) })
        : t("node.assetMissing");
    case "error":
      if(d.pendingExecution?.credit)return t(!d.pendingExecution.credit.job?'workflow.creditUnconfirmed':d.pendingExecution.credit.job.state==='failed'?'workflow.creditReleased':'workflow.creditHeld',{credits:d.pendingExecution.credit.quote.chargeCredits});
      {
        const refusalKey = refusalMessageKey(d.errorInfo?.code);
        if (refusalKey) return t("node.error", { error: t(refusalKey) });
      }
      {
        const message = customerErrorMessage(d.errorInfo?.message ?? d.error ?? t("node.errorUnknown"), d.pendingRequestId ?? d.recoveryRequestId, managed);
        return t("node.error", { error: d.errorInfo?.creditsPolicy ? `${message} ${t("credits.policyNotice")}` : message });
      }
    default:
      return "";
  }
}

/**
 * The status tone a node's state is told in: an icon and a word, never a colour alone (plan v2 2.1, the status grammar). An empty node has
 * nothing to say, so it is plain text. A node held by the ledger shows its own row and does not come here.
 */
export function nodeStatusTone(status: ImageNodeData["status"]): StatusTone | null {
  switch (status) {
    case "pending":
    case "reconciling": return "progress";
    case "ready": return "done";
    case "error": return "error";
    case "stale":
    case "asset-missing": return "warning";
    default: return null;
  }
}
