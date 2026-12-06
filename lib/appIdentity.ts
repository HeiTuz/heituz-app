/**
 * Identity of a HeiTuz server. `/api/health` carries `app: "imggen2"`, and anything that decides
 * whether to attach to, stop or take over a running server (the CLI runtime resolver, the desktop
 * shell, the doctor) treats an answer without it as someone else's server and never touches it.
 */
export const APP_ID = "imggen2";

export function isImgGen2Health(body: unknown): boolean {
  return typeof body === "object" && body !== null && !Array.isArray(body) && (body as { app?: unknown }).app === APP_ID;
}
