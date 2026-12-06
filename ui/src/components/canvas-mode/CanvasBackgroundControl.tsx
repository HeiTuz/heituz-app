import type { CanvasExportBackground, HexColor } from "../../types/canvas";
import { useI18n } from "../../i18n";
import { ToggleButton } from "../ui";

interface CanvasBackgroundControlProps {
  mode: CanvasExportBackground;
  matteColor: HexColor;
  onModeChange: (mode: CanvasExportBackground) => void;
  onMatteColorChange: (color: HexColor) => void;
}

export function CanvasBackgroundControl({
  mode,
  matteColor,
  onModeChange,
  onMatteColorChange,
}: CanvasBackgroundControlProps) {
  const { t } = useI18n();
  return (
    <div className="canvas-toolbar__bg" role="group" aria-label={t("canvas.toolbar.bgGroup")}>
      <span>{t("canvas.toolbar.bgGroup")}</span>
      <ToggleButton
        className="canvas-toolbar__bg-tab"
        label={t("canvas.toolbar.bgAlpha")}
        isPressed={mode === "alpha"}
        onPressedChange={() => onModeChange("alpha")}
      />
      <ToggleButton
        className="canvas-toolbar__bg-tab"
        label={t("canvas.toolbar.bgMatte")}
        isPressed={mode === "matte"}
        onPressedChange={() => onModeChange("matte")}
      />
      {mode === "matte" ? (
        <input
          type="color"
          aria-label={t("canvas.toolbar.bgMatteColor")}
          value={matteColor}
          onChange={(event) => onMatteColorChange(event.target.value as HexColor)}
        />
      ) : null}
    </div>
  );
}
