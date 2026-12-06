import type { ComponentProps } from "react";
import { CanvasModeStage } from "./CanvasModeStage";
import { CanvasViewportMiniMap } from "./CanvasViewportMiniMap";
import { CanvasModeFloatingToolbar } from "./CanvasModeFloatingToolbar";
import { CanvasRetouchPanel } from "./retouch/CanvasRetouchPanel";
import { CanvasSaveStatus } from "./CanvasSaveStatus";
import { CanvasModeResultDetails } from "./CanvasModeResultDetails";
import { SegmentsPanel } from "./SegmentsPanel";
import { CanvasStageArea } from "./CanvasStageArea";

interface Props {
  readonly container: ComponentProps<"div">;
  readonly stage: ComponentProps<typeof CanvasModeStage>;
  readonly minimap: ComponentProps<typeof CanvasViewportMiniMap> | null;
  readonly toolbar: ComponentProps<typeof CanvasModeFloatingToolbar> | null;
  readonly retouch: ComponentProps<typeof CanvasRetouchPanel>["retouch"] | null;
  readonly save: ComponentProps<typeof CanvasSaveStatus> | null;
  readonly details: ComponentProps<typeof CanvasModeResultDetails>;
}

export function CanvasModeViewer({ container, stage, minimap, toolbar, retouch, save, details }: Props) {
  return <div {...container}>
    {stage.canvasOpen ? <CanvasStageArea>
      <CanvasModeStage {...stage} />
      {minimap ? <CanvasViewportMiniMap {...minimap} /> : null}
    </CanvasStageArea> : <CanvasModeStage {...stage} />}
    {retouch ? <CanvasRetouchPanel retouch={retouch} /> : null}
    {toolbar ? <CanvasModeFloatingToolbar {...toolbar} /> : null}
    {save ? <CanvasSaveStatus {...save} /> : null}
    {stage.canvasOpen ? null : <CanvasModeResultDetails {...details} />}
    {stage.canvasOpen ? null : <SegmentsPanel image={details.currentImage} />}
  </div>;
}
