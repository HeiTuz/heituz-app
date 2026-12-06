import type { GenerateItem } from "../types";
import { postVideoGenerateStream } from "../lib/api";
import { getHistory } from "../lib/api-history";
import { getInflight } from "../lib/api-inflight";
import { askConfirm } from "../lib/confirmQueue";
import { nodeAnewDialogModel } from "../lib/runPlanDialogModel";
import { VIDEO_NODE_MODEL } from "../../../shared/workflow/videoNode";
import { addHistory, recoverGraphNodesFromHistory } from "./storeGraphSave";
import { HISTORY_LIMIT, saveInFlight, isCanceledGenerationError, type PersistedInFlight } from "./storeHelpers";
import type { AppState, ImageNodeData } from "./storeTypes";
import type { ClientNodeId } from "../lib/graph";
import { abortFlight, clearFlightAbort, registerFlightAbort } from "./flightAbortRegistry";
import { t } from "../i18n";
import { handleError } from "../lib/errorHandler";
import { resolveErrorSpec } from "../lib/errorCodes";
import { buildNodeErrorInfo } from "../lib/nodeErrorInfo";
import { buildVideoNodeRequest, isVideoNode, missingImageInputs, planVideoNode, videoPromptOf, type VideoNodePlan } from "../lib/grokVideoNode";
import { runNodePlanImpl } from "./storeNodeRunPlan";
import { videoFailureText } from "../lib/videoNodeMessages";
import { readVideoNodeInputs, VideoInputError } from "./storeVideoNodeInputs";
import type { VideoGenerateDone } from "../lib/api-generation";

type StoreSet = (p: Partial<AppState>) => void;
type StoreGet = () => AppState;

const patchNode = (set: StoreSet, get: StoreGet, id: string, patch: Partial<ImageNodeData>): void =>
  set({ graphNodes: get().graphNodes.map((node) => node.id === id ? { ...node, data: { ...node.data, ...patch } } : node) });

const IDLE: Partial<ImageNodeData> = { pendingRequestId: null, pendingPhase: null, pendingStartedAt: null };

const lookupInProgress = new Set<string>();

/** A 4xx answer other than 408 is the server refusing the request, the one failure that shows nothing was made or billed. */
const refusal = (status: unknown): boolean => typeof status === "number" && status >= 400 && status < 500 && status !== 408;

/** The answer to a video request never came back and the server gave no refusal: it may still be (or have been) generating. */
function outcomeUnknown(error: unknown): boolean {
  return !(error instanceof VideoInputError) && !refusal((error as { status?: unknown } | null)?.status);
}

type EarlierOutcome = "recovered" | "running" | "failed" | "unknown" | "unreadable";

/**
 * What became of a node's request whose answer never came, from the session history and the server's job records. Only a refusal the
 * server recorded is final. A 5xx, a timeout or a cancel may come after the provider took the job, and a request no record knows (a lost
 * answer, a server restart, a record past its time) may still have been made and billed, so they are "unknown", never a failure.
 */
async function earlierOutcome(id: string, key: string, set: StoreSet, get: StoreGet): Promise<EarlierOutcome> {
  const sessionId = get().activeSessionId;
  const scope = sessionId ? { sessionId } : {};
  const read = await Promise.all([getHistory({ ...scope, limit: HISTORY_LIMIT }), getInflight({ kind: "video", ...scope, includeTerminal: true })])
    .catch(() => null);
  if (!read) return "unreadable";
  const [history, inflight] = read;
  if (history.items.some((item) => item.requestId === key)) {
    await recoverGraphNodesFromHistory(get, set).catch(() => undefined);
    return get().graphNodes.find((node) => node.id === id)?.data.recoveryRequestId ? "unreadable" : "recovered";
  }
  if (inflight.jobs.some((job) => job.requestId === key)) return "running";
  const record = inflight.terminalJobs?.find((job) => job.requestId === key);
  if (record?.status === "error" && refusal(record.httpStatus)) return "failed";
  return record?.status === "completed" ? "unreadable" : "unknown";
}

/** Returns true when the node must not submit: its earlier request is accounted for, still open, or the user did not say yes. */
async function earlierRequestOpen(id: string, set: StoreSet, get: StoreGet): Promise<boolean> {
  const node = get().graphNodes.find((entry) => entry.id === id);
  const key = node?.data.recoveryRequestId;
  if (!node || !key) return false;
  const outcome = await earlierOutcome(id, key, set, get);
  if (outcome === "recovered") { get().showToast(t("videoNode.toast.recovered")); return true; }
  if (outcome === "running") { get().showToast(t("videoNode.toast.stillRunning"), true); return true; }
  if (outcome === "unreadable") { get().showToast(t("videoNode.toast.checkFailed"), true); return true; }
  const prompt = videoPromptOf(get().graphNodes, get().graphEdges, node);
  if (outcome === "unknown" && !await askConfirm(nodeAnewDialogModel(key, "text" in prompt ? prompt.text : node.data.prompt, "grok", VIDEO_NODE_MODEL))) {
    get().showToast(t("videoNode.toast.unknownOutcome"), true);
    return true;
  }
  patchNode(set, get, id, { recoveryRequestId: null });
  return false;
}

export function cancelVideoNodeImpl(id: ClientNodeId, get: StoreGet): void {
  const key = get().graphNodes.find((node) => node.id === id)?.data.pendingRequestId;
  if (key) abortFlight(key);
}

/** Runs one Grok Video node through the classic video request (/api/video/generate); the image run engine never sees it. */
export async function runVideoNodeImpl(id: ClientNodeId, set: StoreSet, get: StoreGet): Promise<void> {
  const node = get().graphNodes.find((entry) => entry.id === id);
  if (!node || !isVideoNode(node) || node.data.status === "pending" || node.data.status === "reconciling" || lookupInProgress.has(id)) return;
  lookupInProgress.add(id);
  const blocked = await earlierRequestOpen(id, set, get).finally(() => lookupInProgress.delete(id));
  if (blocked) return;
  const sessionId = get().activeSessionId;
  let plan = planVideoNode(get().graphNodes, get().graphEdges, id);
  if (plan.ok === false && plan.reason === "imageMissing") {
    // The images the clip reads are made first, all of them in one "run up to here" plan with its own confirm.
    const missing = missingImageInputs(get().graphNodes, get().graphEdges, id);
    if (missing.length > 0) {
      const made = await runNodePlanImpl(missing[0]!, "upstream", set, get, undefined, { targets: missing.slice(1) });
      if (!made || get().activeSessionId !== sessionId) return;
      plan = planVideoNode(get().graphNodes, get().graphEdges, id);
    }
  }
  const startedAt = Date.now();
  const flightId = `vid_${startedAt}_${Math.random().toString(36).slice(2, 6)}`;
  if (plan.ok === false) {
    const message = videoFailureText(plan.reason, plan.slot);
    patchNode(set, get, id, { status: node.data.imageUrl ? "ready" : "error", error: message, errorInfo: null });
    get().showToast(message, true);
    return;
  }
  const controller = new AbortController();
  registerFlightAbort(flightId, controller);
  const inFlight: PersistedInFlight[] = [...get().inFlight,
    { id: flightId, prompt: plan.prompt, startedAt, kind: "video" as const, sessionId, clientNodeId: id }];
  saveInFlight(inFlight);
  patchNode(set, get, id, { status: "pending", pendingRequestId: flightId, recoveryRequestId: null, pendingPhase: "queued", pendingStartedAt: startedAt, error: undefined, errorInfo: null });
  set({ inFlight, activeGenerations: inFlight.length, videoProgress: 0 });
  // sanitizeForSave stores a pending node's request as its recovery id, so a reload looks the request up before sending again.
  get().scheduleGraphSave();
  get().startInFlightPolling();
  try {
    // Reading the photos of an element happens after the node shows its request, so a second click cannot start another.
    const resolved = await readVideoNodeInputs(plan, set, get, controller.signal);
    const built = buildVideoNodeRequest(get().graphNodes, get().graphEdges, id, { requestId: flightId, sessionId }, resolved);
    if (built.ok === false) throw new VideoInputError(built.reason, built.slot);
    const result = await postVideoGenerateStream(built.request, {
      onPlanning: () => set({ inFlight: get().inFlight.map((f) => f.id === flightId ? { ...f, phase: "planning" } : f) }),
      onSubmitted: () => set({ inFlight: get().inFlight.map((f) => f.id === flightId ? { ...f, phase: "streaming" } : f) }),
      onProgress: ({ progress }) => set({ videoProgress: progress ?? null }),
    }, { signal: controller.signal });
    await settleSuccess(id, result, { flightId, sessionId, startedAt, prompt: plan.prompt }, set, get);
  } catch (error) {
    if (get().activeSessionId === sessionId) {
      settleFailure(id, error, flightId, controller.signal.aborted, set, get);
      get().scheduleGraphSave();
    }
  } finally {
    const remaining = get().inFlight.filter((f) => f.id !== flightId);
    saveInFlight(remaining);
    clearFlightAbort(flightId);
    set({ inFlight: remaining, activeGenerations: remaining.length, videoProgress: null });
    get().startInFlightPolling();
  }
}

type Flight = { readonly flightId: string; readonly sessionId: string | null; readonly startedAt: number; readonly prompt: Extract<VideoNodePlan, { ok: true }>["prompt"] };

async function settleSuccess(id: string, result: VideoGenerateDone, flight: Flight, set: StoreSet, get: StoreGet): Promise<void> {
  if (get().activeSessionId === flight.sessionId) {
    patchNode(set, get, id, {
      serverNodeId: result.filename.replace(/\.[^.]+$/, ""), imageUrl: result.url, status: "ready", error: undefined, errorInfo: null,
      ...IDLE, recoveryRequestId: null, elapsed: result.elapsed ?? undefined,
      video: (result.video ?? null) as ImageNodeData["video"],
    });
    get().scheduleGraphSave();
    void get().flushGraphSave("video-node-complete");
  }
  const item: GenerateItem = {
    image: result.url, filename: result.filename, url: result.url, mediaType: "video", prompt: flight.prompt, elapsed: result.elapsed,
    video: result.video ?? {}, videoSeries: result.videoSeries ?? null, videoContinuity: result.videoContinuity ?? null,
    revisedPrompt: result.revisedPrompt ?? null, requestId: result.requestId ?? flight.flightId, createdAt: Date.now(), sessionId: flight.sessionId,
  };
  await addHistory(item, set, get, { autoSelectStartedAt: flight.startedAt });
}

function settleFailure(id: string, error: unknown, flightId: string, aborted: boolean, set: StoreSet, get: StoreGet): void {
  const had = get().graphNodes.find((node) => node.id === id)?.data.imageUrl;
  if (error instanceof VideoInputError && !aborted) {
    const message = videoFailureText(error.reason, error.slot);
    patchNode(set, get, id, { status: had ? "ready" : "error", ...IDLE, error: message, errorInfo: null });
    get().showToast(message, true);
    return;
  }
  if (aborted || isCanceledGenerationError(error)) { patchNode(set, get, id, { status: had ? "ready" : "empty", ...IDLE, error: undefined, errorInfo: null }); return; }
  if (outcomeUnknown(error)) {
    const message = resolveErrorSpec(error).code === "JOB_TRACKING_TIMEOUT" ? handleError(error, get()).message : t("videoNode.fail.unknown");
    patchNode(set, get, id, { status: "error", ...IDLE, recoveryRequestId: flightId, error: message, errorInfo: { ...buildNodeErrorInfo(error), message } });
    return;
  }
  const message = error instanceof Error ? error.message : t("videoNode.fail.generic");
  patchNode(set, get, id, { status: "error", ...IDLE, error: message, errorInfo: null });
  get().showToast(message, true);
}
