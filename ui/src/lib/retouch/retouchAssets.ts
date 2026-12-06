// Files under ui/public/retouch/ that the detector loads, relative to the asset base. Local paths only: no CDN (plan 3.2).
// Sizes and sha256 live in ui/public/retouch/manifest.json and are checked by tests/retouch-models-manifest.test.ts.

export const RETOUCH_MODEL_FILES = {
  face: "models/face_landmarker.task",
  pose: "models/pose_landmarker_full.task",
  segmentation: "models/selfie_multiclass_256x256.tflite",
} as const;

/** ES-module build of the MediaPipe wasm runtime. It pairs with a module worker (see detect.worker.ts). */
export const RETOUCH_WASM_FILES = {
  loader: "wasm/vision_wasm_module_internal.js",
  binary: "wasm/vision_wasm_module_internal.wasm",
} as const;

export const RETOUCH_ASSET_FILES: readonly string[] = [
  ...Object.values(RETOUCH_MODEL_FILES),
  ...Object.values(RETOUCH_WASM_FILES),
];
