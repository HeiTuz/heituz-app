import { useI18n } from "../../i18n";
import { editSessionText } from "../../i18n/uiEditSession";
import { CanvasZoomControl } from "./CanvasZoomControl";
import { InfoTip } from "../controls/InfoTip";
import { Button, Kbd } from "../ui";
import { ToolHeader } from "../shell/ToolHeader";

interface CanvasModeTopbarProps {
  zoom: number;
  modeLabel: string;
  closeLabel: string;
  blankCanvasLabel: string;
  blankCanvasAriaLabel: string;
  blankCanvasShortcut: string;
  blankCanvasBusy: boolean;
  shortcutHint: string;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onZoomReset: () => void;
  onCreateBlankCanvas: () => void;
  onClose: () => void;
}

/** The head of the canvas tool over the picture: its name (a level-2 heading), the zoom and the keyboard hint on the left, the blank canvas and the way out on the right. */
export function CanvasModeTopbar({
  zoom,
  modeLabel,
  closeLabel,
  blankCanvasLabel,
  blankCanvasAriaLabel,
  blankCanvasShortcut,
  blankCanvasBusy,
  shortcutHint,
  onZoomIn,
  onZoomOut,
  onZoomReset,
  onCreateBlankCanvas,
  onClose,
}: CanvasModeTopbarProps) {
  const { locale } = useI18n();
  return (
    <div className="canvas-mode-topbar">
      <ToolHeader
        className="canvas-mode-topbar__head"
        title={modeLabel}
        toolsLabel={editSessionText(locale, "canvasBarAria")}
        tools={<div className="canvas-mode-topbar__stack">
          <CanvasZoomControl zoom={zoom} onZoomIn={onZoomIn} onZoomOut={onZoomOut} onZoomReset={onZoomReset} />
          <span className="canvas-mode-topbar__shortcuts"><InfoTip label={modeLabel}>{shortcutHint}</InfoTip></span>
        </div>}
        actions={<>
          <Button
            size="sm"
            className="canvas-mode-topbar__center canvas-mode-blank"
            onClick={onCreateBlankCanvas}
            disabled={blankCanvasBusy}
            label={blankCanvasAriaLabel}
            title={blankCanvasAriaLabel}
          >
            <span>{blankCanvasLabel}</span>
            <Kbd keys={blankCanvasShortcut.toLowerCase()} />
          </Button>
          <Button size="sm" className="canvas-mode-close" onClick={onClose} label={closeLabel}>
            <Kbd keys="esc" />
            <span>{closeLabel}</span>
          </Button>
        </>}
      />
    </div>
  );
}
