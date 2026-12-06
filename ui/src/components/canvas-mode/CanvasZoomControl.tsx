import { useI18n } from "../../i18n";
import { PhosphorIcon } from "../icons/MenuIcons";
import { Button, IconButton } from "../ui";

interface CanvasZoomControlProps {
  zoom: number;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onZoomReset: () => void;
}

export function CanvasZoomControl({
  zoom,
  onZoomIn,
  onZoomOut,
  onZoomReset,
}: CanvasZoomControlProps) {
  const { t } = useI18n();
  const percent = Math.round(zoom * 100);
  return (
    <div className="canvas-toolbar__zoom" role="group" aria-label={t("canvas.toolbar.zoomGroup")}>
      <IconButton
        variant="ghost"
        className="canvas-toolbar__zoom-button"
        onClick={onZoomOut}
        label={t("canvas.toolbar.zoomOut")}
        title={t("canvas.toolbar.zoomOut")}
        icon={<PhosphorIcon name="minus" className="canvas-toolbar__icon canvas-toolbar__icon--small" />}
      />
      <Button
        variant="ghost"
        className="canvas-toolbar__zoom-value"
        onClick={onZoomReset}
        label={t("canvas.toolbar.zoomReset")}
        title={t("canvas.toolbar.zoomReset")}
      >
        {percent}%
      </Button>
      <IconButton
        variant="ghost"
        className="canvas-toolbar__zoom-button"
        onClick={onZoomIn}
        label={t("canvas.toolbar.zoomIn")}
        title={t("canvas.toolbar.zoomIn")}
        icon={<PhosphorIcon name="plus" className="canvas-toolbar__icon canvas-toolbar__icon--small" />}
      />
    </div>
  );
}
