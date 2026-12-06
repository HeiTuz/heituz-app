import { forwardRef } from "react";
import { useI18n } from "../../i18n";
import { AgentSafeImage } from "./AgentSafeImage";
import type { AgentImageHandle } from "./agentTypes";

type Props = {
  image: AgentImageHandle;
  /** The result on screen in the result area. */
  selected?: boolean;
  /** The picture the assistant edits next. */
  editTarget?: boolean;
  compact?: boolean;
  /** Shown large (one result on its own in the conversation): the picture itself, not its thumbnail, whole instead of cropped. */
  large?: boolean;
  onSelect: (imageId: string) => void;
};

export const AgentResultThumb = forwardRef<HTMLButtonElement, Props>(function AgentResultThumb(
  { image, selected = false, editTarget = false, compact = false, large = false, onSelect },
  ref,
) {
  const { t } = useI18n();
  const label = `${t("agent.mediaView")}: ${image.prompt ?? image.filename}${editTarget ? ` (${t("agent.currentImage")})` : ""}`;
  const sizeClass = compact ? " agent-result-thumb--compact" : large ? " agent-result-thumb--large" : "";
  const className = `agent-result-thumb${sizeClass}${selected ? " is-selected" : ""}${editTarget ? " is-edit-target" : ""}`;

  return (
    <button
      ref={ref}
      type="button"
      className={className}
      aria-label={label}
      aria-current={selected ? "true" : undefined}
      onClick={() => onSelect(image.id)}
      title={t("agent.mediaView")}
    >
      <AgentSafeImage
        src={large ? image.url : image.thumbUrl ?? image.url}
        alt={image.prompt ?? t("agent.imageAlt")}
        iconSize={compact ? 14 : 18}
      />
    </button>
  );
});
