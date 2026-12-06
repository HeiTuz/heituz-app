import { createSkinBaseClient, type SkinBaseClient, type SkinWorkerLike } from "./skinWorkerClient";

// The skin analysis worker the retouch panel shares. It starts on the first build, not on import.
// `new Worker(new URL(...), { type: "module" })` is the literal form Vite recognizes and bundles as its own chunk.

let shared: SkinBaseClient | null = null;

export function getSkinBaseClient(): SkinBaseClient {
  shared ??= createSkinBaseClient({
    createWorker: () => new Worker(new URL("./skin.worker.ts", import.meta.url), { type: "module" }) as unknown as SkinWorkerLike,
  });
  return shared;
}

/** Stops the shared worker. The next getSkinBaseClient() starts a fresh one. */
export function disposeSkinBaseClient(): void {
  shared?.dispose();
  shared = null;
}

export { SkinBaseError } from "./skinWorkerClient";
export type { SkinBaseClient } from "./skinWorkerClient";
export type { SkinBaseRequest } from "./skinWorkerProtocol";
