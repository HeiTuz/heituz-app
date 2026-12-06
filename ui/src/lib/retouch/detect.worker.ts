import { decodeInWorker } from "./decodeInWorker";
import { detectSupportEnv, probeSupport } from "./detectSupport";
import { createDetectWorkerHandler } from "./detectWorkerHandler";
import { createMediapipeBackend } from "./mediapipeBackend";
import type { WorkerRequest, WorkerResponse } from "./detectProtocol";

// Worker entry. Must be started as a module worker: the wasm runtime is loaded in its ES-module build (retouchAssets.ts).

const scope = self as unknown as {
  onmessage: ((event: { data: WorkerRequest }) => void) | null;
  postMessage(message: WorkerResponse, options: { transfer: ArrayBuffer[] }): void;
};

const handle = createDetectWorkerHandler({
  backend: createMediapipeBackend(),
  probeSupport: () => probeSupport(detectSupportEnv()),
  decode: decodeInWorker,
  post: (response, transfer) => scope.postMessage(response, { transfer }),
});

scope.onmessage = (event) => { void handle(event.data); };
