import type { useCanvasAnnotations } from "../../hooks/useCanvasAnnotations";
import { useRef, type CSSProperties, type PointerEventHandler, type ReactNode, type RefObject } from "react";
import type { CanvasObjectKey } from "../../lib/canvas/objectKeys";
import { CanvasAnnotationLayer } from "./CanvasAnnotationLayer";
import { CanvasMemoOverlay } from "./CanvasMemoOverlay";

interface CanvasModeStageProps {
  annotationFrameRef: RefObject<HTMLDivElement | null>;
  imageElementRef: RefObject<HTMLImageElement | null>;
  frameClassName: string;
  frameStyle: CSSProperties;
  imageKey: string;
  imageSrc: string;
  fallbackImage: string;
  alt: string;
  canvasOpen: boolean;
  maskOverlayUrl: string | null;
  cleanupLayer?: ReactNode;
  retouchLayer?: ReactNode;
  retouchOutputScale?: number;
  annotations: ReturnType<typeof useCanvasAnnotations>;
  hoveredAnnotationId?: CanvasObjectKey | null;
  onOpenCanvas: () => void;
  onPointerDown: PointerEventHandler<HTMLDivElement>;
  onPointerMove: PointerEventHandler<HTMLDivElement>;
  onPointerUp: PointerEventHandler<HTMLDivElement>;
  onPointerLeave?: PointerEventHandler<HTMLDivElement>;
}

export function CanvasModeStage({
  annotationFrameRef,
  imageElementRef,
  frameClassName,
  frameStyle,
  imageKey,
  imageSrc,
  fallbackImage,
  alt,
  canvasOpen,
  maskOverlayUrl,
  cleanupLayer,
  retouchLayer,
  retouchOutputScale = 1,
  annotations,
  hoveredAnnotationId = null,
  onOpenCanvas,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerLeave,
}: CanvasModeStageProps) {
  const originalBox = useRef({ width: 0, height: 0 });
  const resizeRetouch = Math.abs(retouchOutputScale - 1) > 0.0001;
  const image = imageElementRef.current;
  if (!resizeRetouch && image?.offsetWidth && image.naturalWidth && image.naturalHeight) {
    const maximumHeight = Number.parseFloat(getComputedStyle(image).maxHeight);
    const width = Math.min(image.offsetWidth, maximumHeight * image.naturalWidth / image.naturalHeight);
    originalBox.current = { width, height: width * image.naturalHeight / image.naturalWidth };
  }
  const adjustedStyle = resizeRetouch && originalBox.current.width
    ? { ...frameStyle, width: originalBox.current.width, height: originalBox.current.height * retouchOutputScale }
    : frameStyle;
  return (
    <div
      ref={annotationFrameRef}
      className={`${frameClassName}${resizeRetouch ? " canvas-annotation-frame--retouch-resized" : ""}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onPointerLeave={onPointerLeave}
      style={adjustedStyle}
    >
      <img
        ref={imageElementRef}
        className="result-img"
        key={imageKey}
        src={imageSrc ?? fallbackImage}
        alt={alt}
        decoding="async"
        onDoubleClick={(event) => {
          event.stopPropagation();
          onOpenCanvas();
        }}
      />
      {canvasOpen && maskOverlayUrl ? (
        <img
          className="canvas-background-cleanup-mask"
          src={maskOverlayUrl}
          alt=""
          aria-hidden="true"
          decoding="async"
        />
      ) : null}
      {canvasOpen ? retouchLayer : null}
      {canvasOpen ? cleanupLayer : null}
      {canvasOpen && (
        <>
          <CanvasAnnotationLayer
            paths={annotations.paths}
            boxes={annotations.boxes}
            memos={annotations.memos}
            selectedIds={annotations.selectedIds}
            selectionBox={annotations.selectionBox}
            hoveredId={hoveredAnnotationId}
            activePath={annotations.activePath}
            activeBox={annotations.activeBox}
          />
          <CanvasMemoOverlay
            memos={annotations.memos}
            activeMemoId={annotations.activeMemoId}
            onUpdate={annotations.updateMemo}
            onDelete={annotations.deleteMemo}
            onFocus={annotations.focusMemo}
            onCommit={annotations.commitMemoEdit}
          />
        </>
      )}
    </div>
  );
}
