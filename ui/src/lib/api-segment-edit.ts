import { jsonFetch } from "./api-core";
import type { SegmentView } from "./segments";
import type { GenerateResponse } from "../types";
import type { SegmentEditAnswer } from "../../../shared/segments/selection";

/**
 * Where the cut-outs of an older answer sit (POST /api/segments/locate). Free and local: the server compares the cut-outs it already stored with
 * the library picture and never reaches the cloud, so it can be asked as often as needed. The answer is the segments answer with positions.
 */
export function locateSegments(filename: string, signal?: AbortSignal): Promise<SegmentView> {
  return jsonFetch<SegmentView>("/api/segments/locate", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ filename }),
    ...(signal ? { signal } : {}),
  });
}

/** What a partial edit answers: the usual edit answer and, for a selection, what the server did with it. */
export type SelectionEditResponse = GenerateResponse & { readonly selection?: SegmentEditAnswer };

/** POST /api/edit with a selection (see `selectionEditRequest`): no image and no mask travel with it. */
export function postSelectionEdit(body: Record<string, unknown>): Promise<SelectionEditResponse> {
  return jsonFetch<SelectionEditResponse>("/api/edit", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
}
