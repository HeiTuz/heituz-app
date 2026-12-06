import type { DetectErrorKind, DetectionResult, DetectKind, DetectSource } from "./detectTypes";

// Messages between the page (detectorClient) and the worker (detectWorkerHandler). Every request carries an id that the answer echoes.

export type WorkerRequest =
  | { type: "init"; id: number; assetBase: string; maxEdge: number; maxSourceBytes: number }
  | { type: "warmup"; id: number; kinds: DetectKind[] }
  | { type: "detect"; id: number; imageId: string; source: DetectSource; kinds: DetectKind[] }
  | { type: "dispose"; id: number };

export type WorkerResponse =
  | { type: "ok"; id: number }
  | { type: "result"; id: number; result: DetectionResult }
  | { type: "error"; id: number; error: { kind: DetectErrorKind; message: string } };
