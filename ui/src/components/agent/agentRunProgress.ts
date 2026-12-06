import { isLocalTurn } from "./agentLocalTurns";
import type { AgentQueueItem, AgentSessionRunSummary, AgentTurn } from "./agentTypes";

/** What the progress card shows of the request being made. Null when nothing is being made. */
export type AgentRunProgress = {
  status: "queued" | "planning" | "running";
  startedAt?: number | null;
  progressStage?: AgentQueueItem["progressStage"];
  jobKind?: "image" | "video";
  variantCount?: number;
};

type DeriveAgentRunProgressInput = {
  turns: AgentTurn[];
  queueItems: AgentQueueItem[];
  runSummary?: AgentSessionRunSummary | null;
  localPendingCount: number;
};

export function deriveAgentRunProgress({
  turns,
  queueItems,
  runSummary,
  localPendingCount,
}: DeriveAgentRunProgressInput): AgentRunProgress | null {
  const activeItem = findActiveQueueItem(queueItems);
  const activeMeta = activeItem ? getQueueItemProgressMeta(activeItem) : {};

  if (runSummary?.status === "queued") return { status: "queued", ...activeMeta };

  if (runSummary?.status === "running") {
    const startedAt = activeItem?.startedAt ?? activeItem?.createdAt ?? null;
    // The planner answers before any tool runs: until a tool turn of this run is written, the work is still being planned.
    const hasServerToolTurn = turns.some((turn) =>
      !isLocalTurn(turn) &&
      turn.role === "tool" &&
      (!startedAt || (turn.createdAt ?? 0) >= startedAt)
    );
    return { status: hasServerToolTurn ? "running" : "planning", ...activeMeta };
  }

  // A request on its way to the server, before the queue knows it.
  return localPendingCount > 0 ? { status: "planning" } : null;
}

/** The request being worked on: the running one, else the one that has waited longest. */
export function findActiveQueueItem(queueItems: readonly AgentQueueItem[]): AgentQueueItem | null {
  return [...queueItems]
    .filter((item) => item.status === "running" || item.status === "queued")
    .sort((a, b) => {
      if (a.status !== b.status) return a.status === "running" ? -1 : 1;
      return (a.startedAt ?? a.createdAt) - (b.startedAt ?? b.createdAt);
    })[0] ?? null;
}

function getQueueItemProgressMeta(item: AgentQueueItem) {
  return {
    startedAt: item.startedAt ?? null,
    progressStage: item.progressStage ?? null,
    jobKind: item.plan.mode === "video" || item.plan.videoParams ? "video" as const : "image" as const,
    variantCount: item.plan.plannedVariants || item.plan.prompts.length || 1,
  };
}

/** The words for where the work is: waiting for its turn, getting ready, making, or bringing the result back. */
export function progressStageKey(progress: AgentRunProgress | null): "agent.progressQueued" | "agent.progressDownloading" | "agent.progressGenerating" | "agent.progressPlanning" {
  if (progress?.status === "queued") return "agent.progressQueued";
  if (progress?.progressStage === "downloading") return "agent.progressDownloading";
  if (progress?.status === "running" || progress?.progressStage === "requesting" || progress?.progressStage === "polling") return "agent.progressGenerating";
  return "agent.progressPlanning";
}

/** Time since the work started, as mm:ss. Null before it has started. */
export function formatElapsed(startedAt: number | null | undefined, now: number): string | null {
  if (!startedAt) return null;
  const totalSeconds = Math.max(0, Math.floor((now - startedAt) / 1_000));
  return `${String(Math.floor(totalSeconds / 60)).padStart(2, "0")}:${String(totalSeconds % 60).padStart(2, "0")}`;
}
