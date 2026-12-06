import { useCallback, useEffect, useRef, useState } from "react";
import { fetchApi } from "../lib/api-core";
import type { UserCliName, UserCliStatus } from "../../../lib/userCli/status";

export type UserCliStatuses = Partial<Record<UserCliName, UserCliStatus>>;

/**
 * Where the user-installed agent CLIs are and whether each can be used (GET /api/cli/status). It is read when the settings open and
 * when the user presses "check again", not on a timer: every answer starts the CLIs' own login checks on the server.
 * `failed` is a read that did not come back; the screen then says it could not check, not that nothing is installed.
 */
export function useUserCliStatus() {
  const [statuses, setStatuses] = useState<UserCliStatuses | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const current = useRef(0);
  const read = useCallback(async (refresh: boolean) => {
    const attempt = ++current.current;
    setLoading(true);
    try {
      const res = await fetchApi(`/api/cli/status${refresh ? "?refresh=1" : ""}`);
      if (!res.ok) throw new Error(`CLI status failed: ${res.status}`);
      const body = await res.json() as { cli?: UserCliStatuses };
      if (attempt !== current.current) return;
      setStatuses(body.cli ?? {});
      setFailed(false);
    } catch {
      if (attempt === current.current) setFailed(true);
    } finally {
      if (attempt === current.current) setLoading(false);
    }
  }, []);
  useEffect(() => { void read(false); }, [read]);
  const recheck = useCallback(() => read(true), [read]);
  return { statuses, loading, failed, recheck };
}
