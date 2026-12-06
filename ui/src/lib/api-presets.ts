import type { PresetFeedPage } from "../../../shared/preset/feedTypes";
import { jsonFetch } from "./api-core";

/** What `GET /api/presets/feed` takes; every field narrows or pages the newest-first list. */
export interface PresetFeedRequest {
  readonly limit?: number;
  readonly cursor?: string | null;
  readonly family?: string | null;
  readonly q?: string;
}

export function presetFeedUrl(request: PresetFeedRequest): string {
  const params = new URLSearchParams();
  if (request.limit !== undefined) params.set("limit", String(request.limit));
  if (request.cursor) params.set("cursor", request.cursor);
  if (request.family) params.set("family", request.family);
  if (request.q?.trim()) params.set("q", request.q.trim());
  const query = params.toString();
  return `/api/presets/feed${query ? `?${query}` : ""}`;
}

/** The page, or a rejection when the server answers something that is not one (an older server, a proxy): the screens then show the failure and offer to try again. */
export async function fetchPresetFeed(request: PresetFeedRequest, signal?: AbortSignal): Promise<PresetFeedPage> {
  const page = await jsonFetch<PresetFeedPage>(presetFeedUrl(request), signal ? { signal } : undefined);
  if (!Array.isArray(page?.presets)) throw new Error("Unexpected preset feed response");
  return page;
}
