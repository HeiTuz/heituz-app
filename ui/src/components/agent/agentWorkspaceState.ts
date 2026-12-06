import type { GenerateItem } from "../../types";
import { isLocalTurn } from "./agentLocalTurns";
import type { AgentImageHandle, AgentTurn, AgentWorkspacePayload } from "./agentTypes";

// Pure workspace-state helpers for AgentWorkspace: what an empty workspace is, how server payloads and the optimistic
// local turns are combined, and which picture the result area shows.

export function emptyWorkspace(): AgentWorkspacePayload {
  return {
    sessions: [],
    turnsBySession: {},
    imagesById: {},
    imageIdsBySession: {},
    selectedSessionId: null,
    currentImageId: null,
    allowedTools: [
      "imggen2.get_image_context",
      "imggen2.web_search",
      "imggen2.generate_image",
      "imggen2.generate_video",
      "imggen2.get_generation_errors",
    ],
    manifest: null,
    queueBySession: {},
    runSummaryBySession: {},
  };
}

export function historyItemFromAgentImage(handle: AgentImageHandle): GenerateItem {
  const isVideo = handle.filename.endsWith(".mp4");
  return {
    image: handle.url,
    url: handle.url,
    filename: handle.filename,
    thumb: handle.thumbUrl ?? undefined,
    prompt: handle.prompt ?? undefined,
    revisedPrompt: handle.revisedPrompt ?? null,
    createdAt: handle.createdAt,
    mediaType: isVideo ? "video" : "image",
    kind: "agent",
  };
}

/** The library's own record of a result when it has one (it knows more than the conversation keeps), else what the conversation knows. */
export function libraryItemOf(image: AgentImageHandle, history: readonly GenerateItem[]): GenerateItem {
  return history.find((entry) => entry.filename === image.filename) ?? historyItemFromAgentImage(image);
}

export function appendTurns(current: AgentWorkspacePayload, sessionId: string, turns: AgentTurn[]): AgentWorkspacePayload {
  return {
    ...current,
    turnsBySession: {
      ...current.turnsBySession,
      [sessionId]: [...(current.turnsBySession[sessionId] ?? []), ...turns],
    },
  };
}

/**
 * A request that never reached the server leaves nothing in the conversation: its words go back to the composer, and its
 * local turns (what was said, the "thinking" bubble) are taken out. Left in, they would sit at the end of the conversation
 * for good, with no way to send them again and below everything sent after them.
 */
export function withoutTurns(current: AgentWorkspacePayload, sessionId: string, turnIds: readonly string[]): AgentWorkspacePayload {
  const turns = current.turnsBySession[sessionId];
  if (!turns) return current;
  return { ...current, turnsBySession: { ...current.turnsBySession, [sessionId]: turns.filter((turn) => !turnIds.includes(turn.id)) } };
}

export function mergeWorkspaceWithLocalTurns(
  current: AgentWorkspacePayload,
  incoming: AgentWorkspacePayload,
  settledLocalIds: Set<string>,
): AgentWorkspacePayload {
  const turnsBySession = { ...incoming.turnsBySession };
  for (const [sessionId, currentTurns] of Object.entries(current.turnsBySession)) {
    const incomingTurns = turnsBySession[sessionId] ?? [];
    const incomingIds = new Set(incomingTurns.map((turn) => turn.id));
    const newestIncomingCreatedAt = Math.max(0, ...incomingTurns.map((turn) => turn.createdAt ?? 0));
    const carryTurns = currentTurns.filter((turn) => {
      if (settledLocalIds.has(turn.id) || incomingIds.has(turn.id)) return false;
      if (isLocalTurn(turn) || turn.status === "streaming") return true;
      return (turn.createdAt ?? 0) >= newestIncomingCreatedAt;
    });
    if (carryTurns.length > 0) turnsBySession[sessionId] = [...incomingTurns, ...carryTurns];
  }
  return { ...incoming, turnsBySession };
}

/**
 * An answer that must not move the user: the server names a selected conversation in every answer (its newest one when
 * none was asked for), which is not a reason to leave the conversation, or the not yet started one, on screen.
 */
export function withSelectionKept(current: AgentWorkspacePayload, incoming: AgentWorkspacePayload): AgentWorkspacePayload {
  return { ...incoming, selectedSessionId: current.selectedSessionId, currentImageId: current.currentImageId };
}

/**
 * The picture the result area shows. Looking at an earlier result is only looking: it stays on screen until the user
 * looks at another one, and it never changes which picture the assistant edits. With nothing picked the area follows the
 * picture being edited, then the newest result.
 */
export function viewedImageOf(
  viewedImageId: string | null,
  editTargetId: string | null,
  images: readonly AgentImageHandle[],
): AgentImageHandle | null {
  const byId = (id: string | null) => (id ? images.find((image) => image.id === id) ?? null : null);
  return byId(viewedImageId) ?? byId(editTargetId) ?? images[images.length - 1] ?? null;
}
