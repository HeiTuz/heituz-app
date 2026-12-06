import { useI18n } from "../../i18n";
import { useAppStore, type ImageNodeData } from "../../store/useAppStore";
import { isVideoUrl } from "../../lib/videoMedia";

/** Run/cancel buttons, the state of the request, and the finished clip with its download. */
export function VideoNodeResult({ id, data }: { id: string; data: ImageNodeData }) {
  const { t } = useI18n();
  const run = useAppStore((state) => state.runVideoNode), cancel = useAppStore((state) => state.cancelVideoNode);
  const busy = data.status === "pending" || data.status === "reconciling";
  const clip = data.imageUrl && isVideoUrl(data.imageUrl) ? data.imageUrl : null;
  const facts = data.video ? [data.video.duration ? `${data.video.duration}s` : "", data.video.resolution ?? "", data.video.aspectRatio ?? ""].filter(Boolean).join(" · ") : "";
  const label = data.recoveryRequestId ? t("videoNode.checkResult") : clip ? t("videoNode.regenerate") : t("videoNode.generate");
  return <div className="video-node__result">
    {busy ? <small role="status" data-testid="video-node-status">{t("videoNode.generating")}</small> : null}
    {!busy && data.status === "error" && data.error ? <small role="alert" className="video-node__error" data-testid="video-node-error">{data.error}</small> : null}
    {clip ? <video className="nodrag nowheel" src={clip} controls preload="metadata" playsInline aria-label={t("videoNode.previewLabel")} data-testid="video-node-preview" /> : null}
    {clip && facts ? <small data-testid="video-node-facts">{facts}</small> : null}
    <div className="video-node__actions">
      {busy
        ? <button className="btn nodrag" type="button" data-testid="video-node-cancel" onClick={() => cancel(id)}>{t("videoNode.cancel")}</button>
        : <button className="btn is-primary nodrag" type="button" data-testid="video-node-run" onClick={() => void run(id)}>{label}</button>}
      {clip ? <a className="btn nodrag" href={clip} download data-testid="video-node-download">{t("videoNode.download")}</a> : null}
    </div>
  </div>;
}
