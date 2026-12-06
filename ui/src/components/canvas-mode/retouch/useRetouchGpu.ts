import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject, type RefObject } from "react";
import type { Vec3 } from "../../../lib/retouch/colorMath";
import type { DetectionResult } from "../../../lib/retouch/detectTypes";
import { computeHistogram, type HistogramData } from "../../../lib/retouch/histogram";
import {
  RetouchRenderer,
  STAGE_PRE_LUT,
  STAGE_RAW,
  type PixelBuffer,
} from "../../../lib/retouch/renderer";
import type { RetouchRecipe } from "../../../lib/retouch/recipe";
import type { SkinPack } from "../../../lib/retouch/skinPack";
import { useSkinPack } from "./useSkinPack";
import { isGradeNeutral, type HslBand } from "../../../lib/retouch/gradeRecipe";
import { filterActive } from "../../../lib/retouch/filterRecipe";
import { schedulePreviewDraw } from "./previewDraw";

export type RetouchStatus = "idle" | "loading" | "ready" | "unsupported" | "too-large" | "source-failed" | "lost";

export interface TooLargeInfo {
  width: number;
  height: number;
  max: number;
}

export interface RetouchGpuArgs {
  open: boolean;
  imageElementRef: RefObject<HTMLImageElement | null>;
  imageKey: string;
  recipe: RetouchRecipe;
  detection: DetectionResult | null;
  clip: number;
  zoom: number;
  wantHistogram: boolean;
  skinTab: boolean;
  /** The skin the person set: unlike `recipe`, it is not swapped for the neutral one while the original is held (the skin analysis keeps its place). */
  skinRecipe: RetouchRecipe["skin"];
  gradeRange: HslBand | null;
}

interface Session {
  canvasRef: RefObject<HTMLCanvasElement | null>;
  rendererRef: MutableRefObject<RetouchRenderer | null>;
  status: RetouchStatus;
  setStatus: (next: RetouchStatus | ((current: RetouchStatus) => RetouchStatus)) => void;
}

/** Reads a (2r+1)^2 window around a normalised point as 0..1 encoded RGB. */
function sampleWindow(buffer: PixelBuffer, nx: number, ny: number, radius = 2): Vec3 {
  const cx = Math.min(buffer.width - 1, Math.max(0, Math.round(nx * (buffer.width - 1))));
  const cy = Math.min(buffer.height - 1, Math.max(0, Math.round(ny * (buffer.height - 1))));
  const sum: Vec3 = [0, 0, 0];
  let count = 0;
  for (let y = Math.max(0, cy - radius); y <= Math.min(buffer.height - 1, cy + radius); y += 1) {
    for (let x = Math.max(0, cx - radius); x <= Math.min(buffer.width - 1, cx + radius); x += 1) {
      const i = (y * buffer.width + x) * 4;
      sum[0] += buffer.data[i];
      sum[1] += buffer.data[i + 1];
      sum[2] += buffer.data[i + 2];
      count += 1;
    }
  }
  return [sum[0] / count / 255, sum[1] / count / 255, sum[2] / count / 255];
}

function previewBufferSize(renderer: RetouchRenderer, canvas: HTMLCanvasElement, zoom: number) {
  const scale = (window.devicePixelRatio || 1) * zoom;
  const width = Math.min(
    renderer.sourceWidth,
    renderer.maxSide,
    Math.max(64, Math.round((canvas.offsetWidth || renderer.sourceWidth) * scale)),
  );
  return { width, height: Math.max(1, Math.round((width * renderer.outputHeight) / renderer.sourceWidth)) };
}

function compactLocals(locals: RetouchRecipe["locals"]): unknown {
  return locals.map((local) => (local.mask.type === "semantic"
    ? { ...local, mask: { type: local.mask.type, target: local.mask.target, feather: local.mask.feather, invert: local.mask.invert, digest: local.mask.digest } }
    : local));
}

/** Creates the renderer on the visible canvas while the panel is open and tears it down after. */
function useRendererLifecycle(open: boolean, session: Session, onClosed: () => void) {
  const { canvasRef, rendererRef, setStatus } = session;
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!open || !canvas) return undefined;
    const renderer = RetouchRenderer.create(canvas, { onContextLost: () => setStatus("lost") });
    if (!renderer) {
      setStatus("unsupported");
      return undefined;
    }
    rendererRef.current = renderer;
    setStatus("loading");
    return () => {
      renderer.dispose();
      rendererRef.current = null;
      setStatus("idle");
      onClosed();
    };
  }, [open, canvasRef, rendererRef, setStatus, onClosed]);
}

/** Uploads the displayed image as the source texture (once per image version). */
function useSourceUpload(
  open: boolean,
  session: Session,
  imageElementRef: RefObject<HTMLImageElement | null>,
  imageKey: string,
  onUploaded: (raw: PixelBuffer | null, tooLarge: TooLargeInfo | null) => void,
) {
  const { rendererRef, setStatus } = session;
  useEffect(() => {
    const renderer = rendererRef.current;
    const image = imageElementRef.current;
    if (!open || !renderer || !image) return undefined;
    const cleanup = () => {
      image.removeEventListener("load", upload);
      image.removeEventListener("error", fail);
    };
    const fail = () => { cleanup(); setStatus("source-failed"); };
    const upload = () => {
      cleanup();
      const { naturalWidth: width, naturalHeight: height } = image;
      if (!width || !height) { fail(); return; }
      if (!renderer.fits(width, height)) {
        onUploaded(null, { width, height, max: renderer.maxSide });
        setStatus("too-large");
        return;
      }
      try {
        renderer.setSource(image, width, height);
      } catch {
        setStatus("source-failed");
        return;
      }
      onUploaded(renderer.renderSmall(STAGE_RAW), null);
      setStatus("ready");
    };
    setStatus((current) => (current === "unsupported" || current === "lost" ? current : "loading"));
    if (!image.complete) {
      image.addEventListener("load", upload, { once: true });
      image.addEventListener("error", fail, { once: true });
      return cleanup;
    }
    upload();
    return undefined;
  }, [open, imageKey, imageElementRef, rendererRef, setStatus, onUploaded]);
}

/** Pushes the recipe to the GPU and redraws once per frame, following size and zoom changes. */
function usePreviewDraw(open: boolean, session: Session, args: Pick<RetouchGpuArgs, "recipe" | "clip" | "zoom" | "detection" | "gradeRange"> & { skinPack: SkinPack | null }, sourceVersion: number, setOutputScale: (scale: number) => void) {
  const { canvasRef, rendererRef, status } = session;
  const [layoutVersion, setLayoutVersion] = useState(0);
  const { recipe, detection, clip, zoom, skinPack, gradeRange } = args;
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!open || !canvas) return undefined;
    const observer = new ResizeObserver(() => setLayoutVersion((version) => version + 1));
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [open, canvasRef]);
  useEffect(() => {
    const renderer = rendererRef.current;
    const canvas = canvasRef.current;
    if (status !== "ready" || !renderer || !canvas) return undefined;
    return schedulePreviewDraw(renderer, { recipe, detection, skinPack, clip, gradeRange }, {
      requestFrame: (callback) => requestAnimationFrame(callback),
      cancelFrame: (handle) => cancelAnimationFrame(handle),
      setOutputScale,
      bufferSize: () => previewBufferSize(renderer, canvas, zoom),
    });
  }, [status, sourceVersion, layoutVersion, recipe, detection, skinPack, clip, zoom, gradeRange, canvasRef, rendererRef, setOutputScale]);
}

/** The pre-table image only changes with the colour sliders, so levels/curve drags never re-read it. */
function useHistogram(
  session: Session,
  sourceVersion: number,
  colorKey: string,
  wanted: boolean,
  setHistogram: (data: HistogramData) => void,
) {
  const { rendererRef, status } = session;
  useEffect(() => {
    const renderer = rendererRef.current;
    if (status !== "ready" || !renderer || !wanted) return;
    setHistogram(computeHistogram(renderer.renderSmall(STAGE_PRE_LUT).data));
  }, [status, sourceVersion, colorKey, wanted, rendererRef, setHistogram]);
}

/** The <img> keeps the layout box; the canvas paints over it, so hide the original while it shows. */
function useHideOriginal(status: RetouchStatus, imageElementRef: RefObject<HTMLImageElement | null>, imageKey: string) {
  useEffect(() => {
    const image = imageElementRef.current;
    if (status !== "ready" || !image) return undefined;
    image.style.visibility = "hidden";
    return () => {
      image.style.visibility = "";
    };
  }, [status, imageKey, imageElementRef]);
}

export function useRetouchGpu(args: RetouchGpuArgs) {
  const { open, imageElementRef, imageKey, recipe, wantHistogram, detection, skinTab, skinRecipe } = args;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<RetouchRenderer | null>(null);
  const rawRef = useRef<PixelBuffer | null>(null);
  const [status, setStatus] = useState<RetouchStatus>("idle");
  const [tooLarge, setTooLarge] = useState<TooLargeInfo | null>(null);
  const [histogram, setHistogram] = useState<HistogramData | null>(null);
  const [sourceVersion, setSourceVersion] = useState(0);
  const [outputScale, setOutputScale] = useState(1);
  const [skinFailed, setSkinFailed] = useState(false);
  const session: Session = { canvasRef, rendererRef, status, setStatus };

  const onClosed = useCallback(() => {
    rawRef.current = null;
    setTooLarge(null);
    setHistogram(null);
  }, []);
  const onUploaded = useCallback((raw: PixelBuffer | null, large: TooLargeInfo | null) => {
    rawRef.current = raw;
    setTooLarge(large);
    if (raw) setSourceVersion((version) => version + 1);
  }, []);

  useRendererLifecycle(open, session, onClosed);
  useSourceUpload(open, session, imageElementRef, imageKey, onUploaded);
  const { pack: skinPack, pending: skinPending } = useSkinPack(open, skinTab, skinRecipe, detection, rawRef, sourceVersion, setSkinFailed);
  const [baked, setBaked] = useState({ grade: recipe.grade, filter: recipe.filter });
  useEffect(() => {
    const timer = window.setTimeout(() => setBaked({ grade: recipe.grade, filter: recipe.filter }), 80);
    return () => window.clearTimeout(timer);
  }, [recipe.grade, recipe.filter]);
  const preview = useMemo(() => isGradeNeutral(recipe.grade) && !filterActive(recipe.filter) ? recipe : { ...recipe, ...baked }, [recipe, baked]);
  usePreviewDraw(open, session, { ...args, recipe: preview, skinPack }, sourceVersion, setOutputScale);
  useHistogram(session, sourceVersion, JSON.stringify([preview.color, preview.body, preview.grade, preview.filter.id, preview.filter.strength, compactLocals(preview.locals)]), wantHistogram, setHistogram);
  useHideOriginal(status, imageElementRef, imageKey);

  const sampleRaw = useCallback((nx: number, ny: number): Vec3 | null => (
    rawRef.current ? sampleWindow(rawRef.current, nx, ny) : null
  ), []);
  const samplePreLut = useCallback((nx: number, ny: number): Vec3 | null => {
    const renderer = rendererRef.current;
    return renderer ? sampleWindow(renderer.renderSmall(STAGE_PRE_LUT), nx, ny) : null;
  }, []);
  const renderFull = useCallback((): PixelBuffer => {
    const renderer = rendererRef.current;
    if (!renderer) throw new Error("retouch_renderer_missing");
    renderer.setRecipe(recipe);
    renderer.setWarp(recipe, detection);
    renderer.setSkin(recipe.skin, skinPack);
    return renderer.renderFull();
  }, [recipe, detection, skinPack]);

  return { canvasRef, status, tooLarge, histogram, sampleRaw, samplePreLut, renderFull, outputScale, skinPack, skinFailed, skinPending };
}
