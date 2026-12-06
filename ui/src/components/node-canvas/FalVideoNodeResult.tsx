import { useI18n } from "../../i18n";
import type { ImageNodeData } from "../../store/useAppStore";
import { isVideoUrl } from "../../lib/videoMedia";

/** The clip a fal video node saved, with its download, and the error it ended with. */
export function FalVideoNodeResult({ data }: { data: ImageNodeData }) {
  const { t } = useI18n();
  const clip = data.imageUrl && isVideoUrl(data.imageUrl) ? data.imageUrl : null;
  const facts = data.video ? [data.video.duration ? `${data.video.duration}s` : "", data.video.resolution ?? "", data.video.aspectRatio ?? ""].filter(Boolean).join(" · ") : "";
  return <div className="video-node__result">
    {data.error ? <small role="alert" className="video-node__error" data-testid="fal-video-error">{data.error}</small> : null}
    {clip ? <video className="nodrag nowheel" src={clip} controls preload="metadata" playsInline aria-label={t("videoNode.previewLabel")} data-testid="fal-video-preview" /> : null}
    {clip && facts ? <small data-testid="fal-video-facts">{facts}</small> : null}
    {clip ? <div className="video-node__actions"><a className="btn nodrag" href={clip} download data-testid="fal-video-download">{t("videoNode.download")}</a></div> : null}
  </div>;
}
