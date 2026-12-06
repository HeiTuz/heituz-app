import { jsonFetch } from "./api-core";

export type MpwLoginState = { phase: "idle" | "starting" | "pending" | "complete" | "canceled" | "error"; sessionId?: string };
type LoginView = { sessionId: string; status: "pending" | "complete" | "error" | "canceled" | "expired" };
const LOGIN_PATH = "/api/mpw/accounts/claude/login";

/** Creating the client and reading state never start authentication. */
export function createClaudeMpwLoginClient(onState: (state: MpwLoginState) => void, onComplete: () => void,
  request: typeof jsonFetch = jsonFetch) {
  let state: MpwLoginState = { phase: "idle" }, disposed = false, generation = 0, starting = false;
  const publish = (next: MpwLoginState) => { state = next; if (!disposed) onState(next); };
  const cancelSession = async (id: string) => { await request(`${LOGIN_PATH}/${encodeURIComponent(id)}`, { method: "DELETE" }); };
  const accept = (view: LoginView) => {
    if (!view || typeof view.sessionId !== "string" || !/^[a-zA-Z0-9-]{1,80}$/.test(view.sessionId)) throw Error("Invalid login session");
    if (view.status === "pending") publish({ phase: "pending", sessionId: view.sessionId });
    else if (view.status === "complete") { publish({ phase: "complete" }); onComplete(); }
    else if (view.status === "canceled") publish({ phase: "canceled" });
    else publish({ phase: "error" });
  };
  return {
    async start() {
      if (disposed || starting || state.phase === "pending") return;
      const attempt = ++generation;
      starting = true;
      publish({ phase: "starting" });
      try {
        const view = await request<LoginView>(LOGIN_PATH, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ explicitRequest: true }) });
        if (disposed || generation !== attempt) {
          if (view?.sessionId && /^[a-zA-Z0-9-]{1,80}$/.test(view.sessionId)) await cancelSession(view.sessionId);
          return;
        }
        accept(view);
      } catch { if (!disposed && generation === attempt) publish({ phase: "error" }); }
      finally { starting = false; }
    },
    async poll() {
      if (disposed || state.phase !== "pending") return;
      const attempt = generation, id = state.sessionId!;
      try {
        const view = await request<LoginView>(`${LOGIN_PATH}/${encodeURIComponent(id)}`);
        if (!disposed && attempt === generation && state.phase === "pending" && state.sessionId === id) {
          if (view.sessionId !== id) throw Error("Unbound login status");
          accept(view);
        }
      } catch { if (!disposed && attempt === generation && state.phase === "pending" && state.sessionId === id) publish({ phase: "error", sessionId: id }); }
    },
    async cancel() {
      ++generation;
      const id = state.sessionId;
      publish({ phase: "canceled" });
      if (id) {
        try { await cancelSession(id); }
        catch { if (!disposed) publish({ phase: "error", sessionId: id }); }
      }
    },
    dispose() {
      disposed = true;
      ++generation;
      if (state.sessionId) void cancelSession(state.sessionId).catch(() => {});
    },
  };
}
