import { useCallback, useEffect, useRef, useState } from "react";
import { deleteCanvasAnnotations, saveCanvasAnnotations } from "../lib/api";
import type { useCanvasAnnotations } from "./useCanvasAnnotations";

export function useCanvasDraftAutosave(
  annotations: ReturnType<typeof useCanvasAnnotations>,
  filename: string | undefined,
  enabled: boolean,
) {
  const [failedFilename, setFailedFilename] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const { isDirty, hasAnnotations, toPayload, markSaved } = annotations;
  const latest = useRef({ filename, toPayload });
  latest.current = { filename, toPayload };
  const timer = useRef<number | undefined>(undefined);
  const pending = useRef<Promise<boolean> | null>(null);
  const flush = useCallback((): Promise<boolean> => {
    window.clearTimeout(timer.current);
    if (!enabled || !filename || !isDirty) return Promise.resolve(true);
    const payload = toPayload();
    const request = Promise.resolve(pending.current).then(() => hasAnnotations
      ? saveCanvasAnnotations(filename, payload)
      : deleteCanvasAnnotations(filename));
    const saving = request.then(() => {
      const cancelled = latest.current.filename !== filename;
      if (!cancelled) markSaved(payload);
      if (!cancelled) setFailedFilename(null);
      return !cancelled && latest.current.toPayload === toPayload;
    }).catch(() => {
      const cancelled = latest.current.filename !== filename;
      if (!cancelled) setFailedFilename(filename);
      return false;
    });
    pending.current = saving;
    return saving;
  }, [enabled, filename, isDirty, hasAnnotations, toPayload, markSaved]);
  const retry = useCallback(() => {
    if (!enabled || !filename) return;
    setFailedFilename(null);
    setRetryCount(count => count + 1);
  }, [enabled, filename]);
  useEffect(() => {
    if (!enabled || !filename || !isDirty || failedFilename === filename) return;
    timer.current = window.setTimeout(() => { void flush(); }, 500);
    return () => window.clearTimeout(timer.current);
  }, [enabled, filename, isDirty, failedFilename, retryCount, flush]);
  return { failed: enabled && isDirty && failedFilename === filename, retry, flush };
}
