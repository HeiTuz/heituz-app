import { useState, type SyntheticEvent } from "react";
import { useI18n } from "../../i18n";
import { ImageIcon } from "./AgentIcons";
import type { AgentImageHandle } from "./agentTypes";

function formatDuration(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

export function AgentVideoPreview({ image }: { image: AgentImageHandle }) {
  const { t } = useI18n();
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [duration, setDuration] = useState<number | null>(null);
  const [retryKey, setRetryKey] = useState(0);

  const handleMetadata = (event: SyntheticEvent<HTMLVideoElement>) => {
    const nextDuration = event.currentTarget.duration;
    setDuration(Number.isFinite(nextDuration) ? nextDuration : null);
    setState("ready");
  };
  const retry = () => {
    setState("loading");
    setDuration(null);
    setRetryKey((value) => value + 1);
  };

  return (
    <div className="agent-video-preview">
      {state === "loading" ? <div className="agent-video-preview__skeleton" role="status">{t("agent.mediaLoading")}</div> : null}
      {state === "error" ? (
        <div className="agent-video-preview__error" role="alert">
          <ImageIcon size={34} />
          <span>{t("agent.mediaLoadFailed")}</span>
          <button type="button" onClick={retry}>{t("agent.mediaRetry")}</button>
        </div>
      ) : (
        <video
          key={retryKey}
          src={image.url}
          controls
          playsInline
          preload="metadata"
          aria-label={image.prompt ?? t("agent.mediaVideoLabel")}
          onLoadedMetadata={handleMetadata}
          onError={() => setState("error")}
        />
      )}
      <div className="agent-video-preview__toolbar">
        <span>{duration == null ? t("agent.mediaDurationUnknown") : t("agent.mediaDuration", { duration: formatDuration(duration) })}</span>
        <a href={image.url} download={image.filename}>{t("agent.mediaDownload")}</a>
      </div>
    </div>
  );
}
