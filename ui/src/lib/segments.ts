import { jsonFetch } from "./api-core";
import { openCloudConsent } from "./cloudConsentPrompt";
import type { GenerateItem } from "../types";

export interface SegmentItem {
  readonly index: number;
  readonly name: string;
  readonly file: string;
  readonly url: string;
  readonly width: number;
  readonly height: number;
  /** Only a measured fraction of the source area, never inferred from crop dimensions. */
  readonly areaRatio?: number;
}
export interface SegmentView {
  readonly state: "none" | "running" | "ready" | "failed" | "signedOut";
  readonly items: readonly SegmentItem[];
  readonly code?: string;
}
export const SEGMENTS_WAITING: SegmentView = { state: "none", items: [] };
const PROCESSING: SegmentView = { state: "running", items: [] };

export function groupSegments(items: readonly SegmentItem[]) {
  const groups = new Map<string, SegmentItem[]>();
  for (const item of items) {
    if (item.areaRatio != null && item.areaRatio < 0.002) continue;
    const group = groups.get(item.name) ?? [];
    group.push(item);
    groups.set(item.name, group);
  }
  return [...groups].map(([name, segments]) => ({ name, segments }));
}

/**
 * Memory belongs to this renderer session. Nothing here ever submits a picture by itself (invariant I7): a result that was just made,
 * opened or added to the library is only read (GET); the one POST is `start`, from the press on "split image".
 */
export class SegmentsSession {
  private readonly views = new Map<string, SegmentView>();
  private readonly reads = new Map<string, Promise<SegmentView>>();
  private readonly listeners = new Set<() => void>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  readonly snapshot = (filename: string) => this.views.get(filename) ?? SEGMENTS_WAITING;

  /** Kept for the generation paths that still report their results here (outside this lane); a result is not remembered for anything. */
  recordGeneration(_item: GenerateItem): void {}

  /** What exists for the picture: the cached answer, the read in flight, or a new read. Never a submit. The second argument is the old auto-start switch and does nothing. */
  observe(filename: string, _unused?: boolean): Promise<SegmentView> {
    const pending = this.reads.get(filename);
    const cached = this.views.get(filename);
    return pending ?? (cached ? Promise.resolve(cached) : this.read(filename));
  }

  private read(filename: string): Promise<SegmentView> {
    const pending = this.request(filename, false).finally(() => this.reads.delete(filename));
    this.reads.set(filename, pending);
    return pending;
  }

  async start(filename: string): Promise<void> {
    await this.observe(filename);
    const state = this.snapshot(filename).state;
    if (state === "running" || state === "ready") return;
    this.publish(filename, PROCESSING, false);
    await this.request(filename, true);
  }

  private publish(filename: string, view: SegmentView, poll = true): void {
    clearTimeout(this.timers.get(filename));
    this.timers.delete(filename);
    this.views.set(filename, view);
    for (const listener of this.listeners) listener();
    if (poll && view.state === "running") {
      this.timers.set(filename, setTimeout(() => { void this.read(filename); }, 1500));
    }
  }

  private async request(filename: string, submit: boolean): Promise<SegmentView> {
    try {
      const response = await jsonFetch<SegmentView>(
        submit ? "/api/segments" : `/api/segments?filename=${encodeURIComponent(filename)}`,
        submit ? { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ filename }) } : undefined,
      );
      const view: SegmentView = response.code === "CLOUD_SESSION_REQUIRED"
        ? { state: "signedOut", items: [] } : response;
      this.publish(filename, view);
      return view;
    } catch (error) {
      const code = error instanceof Error && "code" in error && typeof error.code === "string"
        ? error.code : "SEGMENT_FAILED";
      if (code === "CLOUD_CONSENT_REQUIRED") openCloudConsent();
      const view: SegmentView = { state: code === "CLOUD_SESSION_REQUIRED" ? "signedOut" : "failed",
        items: [], code };
      this.publish(filename, view);
      return view;
    }
  }
}

export const segmentsSession = new SegmentsSession();

/** Saves a file the server already has to the person's machine: the browser's download of `url` under `filename` (no request of the app's own). */
export function downloadUrl(url: string, filename: string): void {
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
}
