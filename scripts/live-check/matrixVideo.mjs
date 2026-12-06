// Video receipt of the live matrix executor: which model a video row asked for,
// which one answered, and whether the app swapped it. The inflight terminal job of /api/video/generate carries only the
// filename (routes/video.ts finishMeta), so a missing field is read from the saved result: GET /api/history?requestId=,
// whose `video` object holds requestedModel, effectiveModel and modelFallback. Reads only; nothing is sent upstream.
import { findField, isSuccess } from './matrixOutcome.mjs';

const KEYS = ['requestedModel', 'effectiveModel', 'modelFallback'];

const keysOf = (tree) => Object.fromEntries(KEYS.map((key) => [key, findField(tree, key)]).filter(([, value]) => value !== undefined));

async function savedKeys(fetchImpl, origin, requestId) {
  try {
    const response = await fetchImpl(`${origin}/api/history?requestId=${encodeURIComponent(requestId)}&limit=10`);
    if (!response.ok) return {};
    const body = await response.json();
    const item = (body?.items ?? []).find((candidate) => candidate?.requestId === requestId);
    return keysOf(item?.video);
  } catch {
    return {};
  }
}

/**
 * @returns {Promise<{ requestedModel: string|null, effectiveModel: string|null, modelFallback: object|string|boolean|null,
 *   source: 'job-meta'|'history'|'none' }>} `source` says where `modelFallback` was read; 'none' means it could not be read,
 *   which is not the same as "no fallback" (the key is present with null in a real answer).
 */
export async function readVideoReceipt({ fetchImpl, origin, requestId, job, wait }) {
  const fromJob = keysOf(job?.meta);
  let saved = {};
  if (isSuccess(job) && fromJob.modelFallback === undefined) {
    saved = await savedKeys(fetchImpl, origin, requestId);
    // The saved result is the only fallback signal on the real server: one more read (after the follow interval) before giving up on it.
    if (saved.modelFallback === undefined && wait) {
      await wait();
      saved = await savedKeys(fetchImpl, origin, requestId);
    }
  }
  const merged = { ...saved, ...fromJob };
  const source = fromJob.modelFallback !== undefined ? 'job-meta' : saved.modelFallback !== undefined ? 'history' : 'none';
  return { requestedModel: merged.requestedModel ?? null, effectiveModel: merged.effectiveModel ?? null, modelFallback: merged.modelFallback ?? null, source };
}
