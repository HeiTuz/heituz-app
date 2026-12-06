import type { PointerEvent } from "react";
import { useEffect, useRef } from "react";
import { rasterizeLocalMask } from "../../../lib/retouch/localMask";
import { useI18n } from "../../../i18n";
import { bodyMapping } from "../../../lib/retouch/bodyWarp";
import { RetouchLandmarkOverlay } from "./RetouchLandmarkOverlay";
import { useRetouchBrushPointer } from "./useRetouchBrushPointer";
import { useRetouchSpotPointer } from "./useRetouchSpotPointer";
import { useLocalMaskPointer } from "./useLocalMaskPointer";
import { LocalMaskOverlay } from "./LocalMaskOverlay";
import { trackPointerGesture } from "./retouchGesture";
import type { RetouchController } from "./useCanvasRetouch";

function BodyBoundaries({ retouch }: { retouch: RetouchController }) {
  const { t } = useI18n();
  const { forward, inverse, heightScale } = bodyMapping(retouch.recipe.body);
  const boundaries = ["neck", "waist", "feet"] as const;
  const labels = {
    neck: t("canvas.retouch.boundaryNeck"),
    waist: t("canvas.retouch.boundaryWaist"),
    feet: t("canvas.retouch.boundaryFeet"),
  };
  const drag = (event: PointerEvent<HTMLButtonElement>, name: typeof boundaries[number]) => {
    event.preventDefault();
    event.stopPropagation();
    const rect = event.currentTarget.parentElement?.getBoundingClientRect();
    if (!rect) return;
    const y = Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height));
    const index = Math.min(inverse.length - 1, Math.round(y * (inverse.length - 1)));
    retouch.moveBoundary(name, inverse[index]);
  };
  return (
    <div className="canvas-retouch-boundaries">
      {boundaries.map((name) => {
        const y = retouch.recipe.body[name];
        const i = Math.min(forward.length - 1, Math.round(y * (forward.length - 1)));
        return <button
          key={name}
          type="button"
          className="canvas-retouch-boundary"
          style={{ top: `${forward[i] / heightScale * 100}%` }}
          aria-label={labels[name]}
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture(event.pointerId);
            trackPointerGesture(retouch.gesture);
            drag(event, name);
          }}
          onPointerMove={(event) => { if (event.buttons) drag(event, name); }}
          onKeyDown={(event) => {
            if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
            event.preventDefault();
            event.stopPropagation();
            retouch.moveBoundary(name, y + (event.key === "ArrowDown" ? 0.005 : -0.005));
          }}
        />;
      })}
    </div>
  );
}

/** WebGL preview, eyedropper/brush pointer target, and optional body boundaries. */
function LocalMaskPreviewCanvas({ retouch }: { retouch: RetouchController }) {
  const overlay = useRef<HTMLCanvasElement>(null);
  const selected = retouch.recipe.locals.find((local) => local.id === retouch.localId);
  const mask = selected?.mask;
  useEffect(() => {
    const target = overlay.current;
    if (!target || retouch.tab !== "locals" || !mask) return;
    const { width, height } = target;
    const field = rasterizeLocalMask(mask, width, height);
    const pixels = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < field.length; i++) pixels[i * 4 + 3] = Math.round(field[i] / 255 * 96);
    target.getContext("2d")?.putImageData(new ImageData(pixels, width, height), 0, 0);
  }, [mask, retouch.tab]);
  return retouch.tab === "locals" && mask ? <canvas ref={overlay} className="canvas-retouch-local-preview" aria-hidden="true" /> : null;
}

/** WebGL preview, eyedropper/brush pointer target, and optional body boundaries. */
export function CanvasRetouchLayer({ retouch }: { retouch: RetouchController }) {
  const brush = useRetouchBrushPointer(retouch);
  const spot = useRetouchSpotPointer(retouch);
  const local = useLocalMaskPointer(retouch);
  const pen = local.drawing ? local : spot.drawing ? spot : brush;
  if (!retouch.open) return null;
  const picking = retouch.pickMode !== null;
  const onPointerDown = (event: PointerEvent<HTMLCanvasElement>) => {
    if (picking) {
      event.stopPropagation();
      event.preventDefault();
      const rect = event.currentTarget.getBoundingClientRect();
      retouch.handlePick((event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height);
    } else {
      pen.onPointerDown(event);
    }
  };
  return (
    <>
      <canvas
        ref={retouch.canvasRef}
        className={`canvas-retouch-layer${picking || pen.drawing ? " canvas-retouch-layer--picking" : ""}`}
        aria-hidden="true"
        onPointerDown={onPointerDown}
        onPointerMove={pen.onPointerMove}
        onPointerUp={pen.onPointerUp}
        onPointerCancel={pen.onPointerUp}
        onPointerLeave={pen.onPointerLeave}
      />
      {retouch.landmarks && retouch.detection.result ? <RetouchLandmarkOverlay result={retouch.detection.result} recipe={retouch.showOriginal ? null : retouch.recipe} /> : null}
      {pen.drawing && pen.cursor ? <div className="canvas-retouch-brush-cursor" aria-hidden="true"
        style={{ left: `${pen.cursor.x * 100}%`, top: `${pen.cursor.y * 100}%`, width: `${(local.drawing ? local.radius : spot.drawing ? spot.radius : retouch.brushSize / 100) * 200}%` }}
      /> : null}
      {retouch.tab === "portrait" && retouch.bodyOpen ? <BodyBoundaries retouch={retouch} /> : null}
      {!retouch.showOriginal ? <><LocalMaskPreviewCanvas retouch={retouch} /><LocalMaskOverlay retouch={retouch} /></> : null}
    </>
  );
}
