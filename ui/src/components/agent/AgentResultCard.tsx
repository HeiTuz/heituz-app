import type { ReactNode } from "react";
import { AgentResultThumb } from "./AgentResultThumb";
import { resultCardLayout } from "./agentThread";
import type { AgentImageHandle } from "./agentTypes";

/**
 * Draws the buttons that stand under a result card, where the screen has no result area to hold them. The card only
 * places them: what they do (and the rest of the app they reach) is the workspace's.
 */
export type AgentResultCardActions = (image: AgentImageHandle, isEditTarget: boolean) => ReactNode;

type Props = {
  imageIds: readonly string[];
  imagesById: Record<string, AgentImageHandle>;
  /** The result the result area (or the viewer) is showing. */
  viewedImageId: string | null;
  /** The picture the assistant edits next. */
  editTargetId: string | null;
  /** Pressing a result looks at it. It never changes which picture the assistant edits. */
  onImageView: (imageId: string) => void;
  /**
   * Set where there is no result area beside the conversation: a card of one result gets its buttons right under it.
   * A grid has none, since a row under several results could not say which one it is for; pressing one opens the viewer.
   */
  actions?: AgentResultCardActions | null | undefined;
};

/** The results of one turn: a single result large, several in a grid. */
export function AgentResultCard({ imageIds, imagesById, viewedImageId, editTargetId, onImageView, actions = null }: Props) {
  const images = imageIds.map((imageId) => imagesById[imageId]).filter((image): image is AgentImageHandle => !!image);
  const only = images.length === 1 ? images[0] : undefined;
  if (images.length === 0) return null;
  const layout = resultCardLayout(images.length);
  return (
    <>
      <div className={`agent-result-card agent-result-card--${layout}`}>
        {images.map((image) => (
          <AgentResultThumb key={image.id} image={image} large={layout === "single"} selected={image.id === viewedImageId} editTarget={image.id === editTargetId} onSelect={onImageView} />
        ))}
      </div>
      {actions && only ? actions(only, only.id === editTargetId) : null}
    </>
  );
}
