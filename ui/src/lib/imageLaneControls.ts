import type { AppState } from "../store/storeTypes";

export function compressionRequest(state: Pick<AppState, "provider" | "format" | "imageLaneControls" | "outputCompression">): { outputCompression?: number } {
  return state.provider === "oauth" && state.format !== "png" && state.imageLaneControls?.outputCompression && state.outputCompression != null
    ? { outputCompression: state.outputCompression } : {};
}

export function partialImageRequest(state: Pick<AppState, "provider" | "imageLaneControls" | "partialPreview">): { partialImages: 0 | 1 | 2 | 3 } {
  const count = state.provider === "oauth" && state.partialPreview ? state.imageLaneControls?.partialImages : 0;
  return { partialImages: count === 1 || count === 2 || count === 3 ? count : 0 };
}
