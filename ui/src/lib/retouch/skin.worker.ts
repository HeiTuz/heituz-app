import { createSkinWorkerHandler } from "./skinWorkerHandler";
import type { SkinWorkerRequest, SkinWorkerResponse } from "./skinWorkerProtocol";

// Worker entry for the skin analysis (masks and blemish search). Started as a module worker, like detect.worker.ts.

const scope = self as unknown as {
  onmessage: ((event: { data: SkinWorkerRequest }) => void) | null;
  postMessage(message: SkinWorkerResponse, options: { transfer: ArrayBuffer[] }): void;
};

const handle = createSkinWorkerHandler({
  post: (response, transfer) => scope.postMessage(response, { transfer }),
});

scope.onmessage = (event) => handle(event.data);
