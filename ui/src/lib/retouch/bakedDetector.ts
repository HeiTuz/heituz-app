import { MEDIAPIPE_FACE_VERSION, parseRetouchBake, type RetouchBake } from "../../../../shared/retouchBake";

/** Provenance of pixels applied now. Baked images reopen neutral: no slider values are restored from it. */
export function bakeForDetector(): RetouchBake {
  return parseRetouchBake({ schema: "imggen2.retouch-bake.v1", pixels: "baked", detector: {
    backend: "mediapipe", version: MEDIAPIPE_FACE_VERSION, topology: "mediapipe-478",
  } });
}
