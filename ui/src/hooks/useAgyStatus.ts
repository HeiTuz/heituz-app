import { fetchApi } from "../lib/api-core";
import { useCallback, useEffect, useState } from "react";
import { getLanAuthEpoch, isLanSessionLocked } from "../lib/lanSession";

type AgyInstalledStatus = { readonly installed: boolean };
export type AgyStatus =
  | { readonly state: "loading" }
  | { readonly state: "ready"; readonly installed: boolean }
  | { readonly state: "error" };

type AgyStatusModel = {
  readonly status: AgyStatus;
  readonly retry: () => void;
};

// Antigravity CLI (`agy`) install detection. Login state is NOT detectable
// (agy has no status command), so this only reports whether the binary exists.
export function useAgyStatus(): AgyStatusModel {
  const [status, setStatus] = useState<AgyStatus>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((current) => current + 1), []);

  useEffect(() => {
    if (isLanSessionLocked()) return;
    const epoch = getLanAuthEpoch();
    let cancelled = false;
    setStatus({ state: "loading" });
    fetchApi("/api/agy/status")
      .then(async (res) => {
        const data: AgyInstalledStatus = await res.json();
        if (cancelled || isLanSessionLocked() || epoch !== getLanAuthEpoch()) return;
        setStatus({ state: "ready", installed: data.installed });
      })
      .catch(() => {
        if (!cancelled && !isLanSessionLocked() && epoch === getLanAuthEpoch()) setStatus({ state: "error" });
      });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  return { status, retry };
}
