import { fetchApi } from "./api-core";
import { createLanAuthError, getLanAuthEpoch, isLanSessionLocked } from "./lanSession";

export type AsyncJobError = Error & { code?: string; status?: number };

function abortError(): DOMException {
  return new DOMException("Aborted", "AbortError");
}

export function mergeAbortSignals(...signals: Array<AbortSignal | undefined>): AbortSignal | undefined {
  const active = signals.filter((signal): signal is AbortSignal => Boolean(signal));
  if (active.length === 0) return undefined;
  if (active.length === 1) return active[0];
  if (typeof AbortSignal.any === "function") {
    return AbortSignal.any(active);
  }
  const controller = new AbortController();
  const abort = () => {
    for (const signal of active) signal.removeEventListener("abort", abort);
    controller.abort();
  };
  if (active.some((signal) => signal.aborted)) abort();
  else active.forEach((signal) => signal.addEventListener("abort", abort, { once: true }));
  return controller.signal;
}

export async function submitAsyncJobWithCapacityRetry<TErrorBody>({
  url,
  payload,
  requestId,
  signal,
  parseError,
}: {
  url: string;
  payload: Record<string, unknown>;
  requestId: string;
  signal?: AbortSignal;
  parseError: (res: Response, data: TErrorBody) => AsyncJobError;
}): Promise<void> {
  const epoch = getLanAuthEpoch();
  // One explicit action submits once. Capacity failures return to the user.
  if (signal?.aborted) throw abortError();
  if (epoch !== getLanAuthEpoch()) throw createLanAuthError(epoch);
  if (isLanSessionLocked()) throw createLanAuthError(epoch - 1);
  const res = await fetchApi(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...payload, async: true, requestId }),
    signal,
  });
  if (res.ok) return;
  const data = await res.json().catch(() => ({})) as TErrorBody;
  throw parseError(res, data);
}
