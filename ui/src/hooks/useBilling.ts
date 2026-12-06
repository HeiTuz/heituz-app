import { useCallback, useEffect, useState } from "react";
import { getBilling } from "../lib/api";
import type { BillingResponse } from "../types";

type BillingState = {
  readonly data: BillingResponse | null;
  readonly error: boolean;
  readonly loading: boolean;
  readonly retry: () => void;
};

export function useBilling(): BillingState {
  const [data, setData] = useState<BillingResponse | null>(null);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((current) => current + 1), []);

  useEffect(() => {
    let cancelled = false;
    setError(false);
    setLoading(true);
    getBilling()
      .then((d) => {
        if (cancelled) return;
        setData(d);
        setLoading(false);
      })
      .catch(() => {
        if (cancelled) return;
        setError(true);
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  return { data, error, loading, retry };
}
