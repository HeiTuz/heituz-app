import { assetMediaUrl } from "../lib/assetPreview";
import { fetchAsDataUrl } from "../lib/image";
import { videoImagesOf, type ResolvedInputs, type VideoNodeFailure, type VideoNodePlan } from "../lib/grokVideoNode";
import { resolveElementInputsForRun } from "./storeNodeElementInputs";
import type { AppState } from "./storeTypes";

type StoreSet = (p: Partial<AppState>) => void;
type StoreGet = () => AppState;

/** What kept the images of a video node from being read: the reason and the socket it concerns. */
export class VideoInputError extends Error {
  constructor(readonly reason: VideoNodeFailure, readonly slot?: number) {
    super(reason);
    this.name = "VideoInputError";
  }
}

/**
 * Reads what a planned video node cannot send as it is. Each image-load (element) node is read by the same path the image
 * runs use (resolveElementInputsForRun: the latest photos of the element, its revision noted on the node). When generated files and
 * data URLs would be mixed, the files are read as data too, so the sockets keep their order in the request.
 */
export async function readVideoNodeInputs(plan: Extract<VideoNodePlan, { ok: true }>, set: StoreSet, get: StoreGet, signal: AbortSignal): Promise<ResolvedInputs> {
  const elements = new Map<string, readonly string[]>();
  for (const input of plan.inputs) {
    if (input.kind === "paths") {
      const paths = plan.options.imageRole === "start" ? input.paths.slice(0, 1) : input.paths;
      const dataUrls: string[] = [];
      for (const path of paths) {
        try { dataUrls.push(await fetchAsDataUrl(assetMediaUrl(path))); } catch { throw new VideoInputError("elementUnresolved", input.slot); }
        signal.throwIfAborted();
      }
      elements.set(input.nodeId, dataUrls);
      continue;
    }
    if (input.kind !== "element") continue;
    const read = await resolveElementInputsForRun([{ nodeId: input.nodeId, elementId: input.elementId, name: input.elementId, missing: false }], set, get);
    signal.throwIfAborted();
    if (read.ok === false) throw new VideoInputError("elementMissing", input.slot);
    if (read.referenceDataUrls.length === 0) throw new VideoInputError("elementUnresolved", input.slot);
    elements.set(input.nodeId, read.referenceDataUrls);
  }
  const first = videoImagesOf(plan, { elements });
  if (!("reason" in first) || first.reason !== "mixedInputs") return { elements };
  const files = new Map<string, string>();
  for (const input of plan.inputs) {
    if (input.kind !== "file") continue;
    try { files.set(input.filename, await fetchAsDataUrl(assetMediaUrl(input.filename))); } catch { throw new VideoInputError("mixedInputs"); }
    signal.throwIfAborted();
  }
  return { elements, files };
}
