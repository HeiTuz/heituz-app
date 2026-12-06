import { jsonFetch } from "./api-core";

/** A cut-out copied into the library as a plain image (POST /api/segments/promote). */
export interface PromotedSegmentFile {
  /** The flat library file name: the same source and cut-out always give the same one. */
  readonly filename: string;
  readonly url: string;
  readonly stem: string;
  readonly index: number;
  readonly name: string;
  /** False when the file was already in the library: a repeated request. */
  readonly created: boolean;
}

/**
 * Copies one listed cut-out (`segments/<hash>/<n>.png`) of a source picture into the library as a flat file, so it can feed the next node like any
 * generated image. Free and local: the server reads the cut-out it already stored and never reaches the cloud. The source is the library path the cut-outs
 * were made from. An answer without a flat file name is a failure, not a result.
 */
export async function promoteSegmentFile(input: { source: string; file: string; sessionId?: string | null }): Promise<PromotedSegmentFile> {
  const answer = await jsonFetch<Partial<PromotedSegmentFile>>("/api/segments/promote", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ source: input.source, file: input.file, ...(input.sessionId ? { sessionId: input.sessionId } : {}) }),
  });
  if (typeof answer.filename !== "string" || !answer.filename || /[\\/\0?#]/.test(answer.filename) || typeof answer.url !== "string") {
    throw Object.assign(new Error("segment promote answer invalid"), { code: "SEGMENT_PROMOTE_FAILED" });
  }
  return { filename: answer.filename, url: answer.url, stem: typeof answer.stem === "string" ? answer.stem : answer.filename.replace(/\.[^.]+$/, ""),
    index: typeof answer.index === "number" ? answer.index : 0, name: typeof answer.name === "string" ? answer.name : "", created: answer.created === true };
}
