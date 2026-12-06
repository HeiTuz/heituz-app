import { useEffect, useState, type RefObject } from "react";
import { detectionBlob } from "../../../lib/retouch/detectSource";
import { DetectorError, disposeRetouchDetector, getRetouchDetector, type DetectionResult, type DetectKind } from "../../../lib/retouch/retouchDetector";

export type DetectionState = {
  status: "idle" | "loading" | "ready" | "unsupported" | "failed";
  result: DetectionResult | null;
};

/** Detect only what the selected tool needs; the image version id is the immutable cache key. */
export function useRetouchDetection(
  open: boolean,
  imageKey: string,
  imageElementRef: RefObject<HTMLImageElement | null>,
  kinds: readonly DetectKind[],
  /** Bump it to detect again for the same image: a failed or empty answer is asked for once more. */
  attempt = 0,
): DetectionState {
  const [state, setState] = useState<DetectionState>({ status: "idle", result: null });

  useEffect(() => {
    if (!open) {
      disposeRetouchDetector();
      setState({ status: "idle", result: null });
    }
  }, [open]);

  useEffect(() => {
    const image = imageElementRef.current;
    if (!open || !image || !kinds.length || !imageKey) return undefined;
    let active = true;
    const detect = async () => {
      setState({ status: "loading", result: null });
      try {
        const source = await detectionBlob(image);
        if (!active) return;
        const result = await getRetouchDetector().detect({ imageId: imageKey, source, kinds: [...kinds] });
        if (active) setState({ status: "ready", result });
      } catch (error) {
        if (active) setState({
          status: error instanceof DetectorError && error.kind === "unsupported" ? "unsupported" : "failed",
          result: null,
        });
      }
    };
    const onLoad = () => { void detect(); };
    if (image.complete && image.naturalWidth) onLoad();
    else image.addEventListener("load", onLoad, { once: true });
    return () => {
      active = false;
      image.removeEventListener("load", onLoad);
    };
  }, [open, imageKey, imageElementRef, kinds, attempt]);

  return state;
}
