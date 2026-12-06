import { useEffect, useState } from "react";
import { updateAgentSession } from "../../lib/agentApi";
import { viewerMayStayOpen } from "./agentResultView";
import { viewedImageOf } from "./agentWorkspaceState";
import type { useAgentWorkspaceData } from "./useAgentWorkspaceData";
import type { AgentImageHandle, AgentLayoutMode } from "./agentTypes";

type Input = {
  data: ReturnType<typeof useAgentWorkspaceData>;
  layoutMode: AgentLayoutMode;
  /** The results of the conversation on screen, oldest first. */
  images: AgentImageHandle[];
  reportError: (error: unknown) => void;
};

/** Which result is being looked at, whether the viewer shows it, and the one way a result becomes the picture that is edited. */
export function useAgentResultView({ data, layoutMode, images, reportError }: Input) {
  const { workspace, selectedSessionId } = data;
  const [viewed, setViewed] = useState<{ key: string; imageId: string } | null>(null);
  const [viewerOpen, setViewerOpen] = useState(false);
  // A look at an earlier result lasts until the conversation changes or a new result arrives.
  const viewKey = `${selectedSessionId ?? ""}:${images.length}`;
  const viewedImage = viewedImageOf(viewed?.key === viewKey ? viewed.imageId : null, workspace.currentImageId, images);
  const hasResult = viewedImage !== null;

  // Also closed when the conversation changes: the viewer was opened on a result of the one that was left.
  useEffect(() => {
    if (!viewerMayStayOpen(layoutMode, hasResult)) setViewerOpen(false);
  }, [layoutMode, hasResult]);
  useEffect(() => setViewerOpen(false), [selectedSessionId]);

  /** Looking at a result. It is local to the screen: nothing is sent, and the picture that is edited stays what it was. */
  const viewImage = (imageId: string) => {
    setViewed({ key: viewKey, imageId });
    if (layoutMode === "single-pane") setViewerOpen(true);
  };
  /** "Edit this picture": the only way a result becomes the one the assistant works on next. */
  const setEditTarget = (imageId: string) => {
    if (!selectedSessionId || workspace.currentImageId === imageId) return;
    const sessionId = selectedSessionId;
    data.setWorkspace((current) => ({ ...current, currentImageId: imageId }));
    void updateAgentSession(sessionId, { currentImageId: imageId }).then(data.applyMutationWorkspace()).catch(reportError);
  };
  // The viewer covers the composer, and the next thing after picking a picture to edit is saying what to change.
  const editFromViewer = (imageId: string) => {
    setEditTarget(imageId);
    setViewerOpen(false);
  };
  return { viewedImage, viewerOpen: viewerOpen && hasResult, viewImage, setEditTarget, editFromViewer, closeViewer: () => setViewerOpen(false) };
}
