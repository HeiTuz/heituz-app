import { useEffect, useRef } from "react";
import type { HistogramData } from "../../../lib/retouch/histogram";

export type HistogramChannel = "rgb" | "r" | "g" | "b" | "luma";

const WIDTH = 256;
const HEIGHT = 96;
const RGB_COLORS: Record<"r" | "g" | "b", string> = {
  r: "rgba(236, 82, 82, 0.62)",
  g: "rgba(76, 190, 104, 0.62)",
  b: "rgba(82, 132, 240, 0.62)",
};

/** The first and last bins hold clipped pixels; scaling by them would flatten everything else. */
function scaleOf(bins: Uint32Array, fallback: number): number {
  let max = 0;
  for (let i = 1; i < 255; i += 1) max = Math.max(max, bins[i]);
  return max > 0 ? max : fallback;
}

function drawBins(context: CanvasRenderingContext2D, bins: Uint32Array, scale: number, fill: string) {
  context.fillStyle = fill;
  for (let i = 0; i < 256; i += 1) {
    const height = Math.min(HEIGHT, (bins[i] / scale) * HEIGHT);
    context.fillRect(i, HEIGHT - height, 1, height);
  }
}

export function drawHistogram(context: CanvasRenderingContext2D, data: HistogramData, channel: HistogramChannel, ink: string) {
  context.clearRect(0, 0, WIDTH, HEIGHT);
  if (channel === "rgb") {
    const scale = Math.max(scaleOf(data.r, data.max), scaleOf(data.g, data.max), scaleOf(data.b, data.max));
    context.globalCompositeOperation = "lighter";
    for (const key of ["r", "g", "b"] as const) drawBins(context, data[key], scale, RGB_COLORS[key]);
    context.globalCompositeOperation = "source-over";
    return;
  }
  const bins = data[channel];
  drawBins(context, bins, scaleOf(bins, data.max), channel === "luma" ? ink : RGB_COLORS[channel]);
}

export function HistogramView({ histogram, channel, label }: { histogram: HistogramData | null; channel: HistogramChannel; label: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    if (!histogram) context.clearRect(0, 0, WIDTH, HEIGHT);
    else drawHistogram(context, histogram, channel, getComputedStyle(canvas).color);
  }, [histogram, channel]);
  // The red, green and blue bars (and the luma ink) are the values being read: a functional colour, drawn in the channel's own hue (plan v2 2.1).
  return <canvas ref={ref} className="canvas-retouch__histogram" data-functional-color width={WIDTH} height={HEIGHT} role="img" aria-label={label} />;
}
