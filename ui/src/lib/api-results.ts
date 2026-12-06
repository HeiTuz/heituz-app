import { jsonFetch } from "./api-core";

/**
 * What a stored result can tell about itself (`routes/results.ts`): where it came from, and the values that made it.
 * Both calls only read.
 */

export interface UnresolvedReference {
  readonly sha256: string;
  readonly bytes: number | null;
}

export interface ResultOrigin {
  readonly filename: string;
  readonly source: "sidecar" | "ledger";
  readonly runId: string | null;
  readonly workflowHash: string | null;
  /** `<id>@<version>` for a template run, null for a graph run. */
  readonly template: string | null;
  /** The values of a template run (the user's own prompt included). References are `{ result }` or were left out; see `unresolvedReferences`. */
  readonly bindings: Readonly<Record<string, unknown>> | null;
  /** Uploaded images the run used and the library no longer holds: a form must have them attached again. */
  readonly unresolvedReferences: readonly UnresolvedReference[];
}

export interface StoredResult {
  readonly sha256: string;
  readonly filename: string;
  readonly url: string;
  readonly bytes: number;
  readonly runId: string;
}

const NOT_FOUND = 404;

/** The origin a result records, or null when it records none (an older result, or one made by another route). */
export async function getResultOrigin(filename: string): Promise<ResultOrigin | null> {
  try {
    return await jsonFetch<ResultOrigin>(`/api/results/${encodeURIComponent(filename)}/bindings`);
  } catch (error) {
    if ((error as { status?: number } | null)?.status === NOT_FOUND) return null;
    throw error;
  }
}

/** The stored result with this content hash, or null when the library no longer holds it. */
export async function getResultBySha(sha256: string): Promise<StoredResult | null> {
  try {
    return await jsonFetch<StoredResult>(`/api/results/by-sha/${encodeURIComponent(sha256)}`);
  } catch (error) {
    if ((error as { status?: number } | null)?.status === NOT_FOUND) return null;
    throw error;
  }
}
