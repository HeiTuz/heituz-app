/** Provenance of already rendered pixels. Never a recipe to replay. */
export interface RetouchBake {
  readonly schema: "imggen2.retouch-bake.v1";
  readonly pixels: "baked";
  readonly detector: {
    readonly backend: "mediapipe" | "ig194";
    readonly version: string;
    readonly topology: string;
  };
}

/** Content identity of the bundled MediaPipe face model, independent of its upstream latest URL. */
export const MEDIAPIPE_FACE_VERSION = "sha256-64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff";

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Closed, bounded data contract: no paths, arbitrary recipe data or credential fields cross the boundary. */
export function parseRetouchBake(value: unknown): RetouchBake {
  if (!record(value) || value.schema !== "imggen2.retouch-bake.v1" || value.pixels !== "baked" || !record(value.detector)) {
    throw new TypeError("Invalid retouch bake metadata");
  }
  const { backend, version, topology } = value.detector;
  const identifier = (v: unknown): v is string => typeof v === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/.test(v);
  if ((backend !== "mediapipe" && backend !== "ig194") || !identifier(version) || !identifier(topology)
    || Object.keys(value).some((key) => !["schema", "pixels", "detector"].includes(key))
    || Object.keys(value.detector).some((key) => !["backend", "version", "topology"].includes(key))) {
    throw new TypeError("Invalid retouch detector metadata");
  }
  return { schema: "imggen2.retouch-bake.v1", pixels: "baked", detector: { backend, version, topology } };
}
