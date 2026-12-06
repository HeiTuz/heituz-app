import { Select } from "../controls/Select";
import type { CanvasAnnotationStyle } from "../../types/canvas";
import { CANVAS_STROKE_WIDTHS, CANVAS_STYLE_COLORS } from "../../hooks/useCanvasAnnotations";
import { useI18n } from "../../i18n";
import { IconButton, Popover } from "../ui";

interface CanvasStylePopoverProps {
  style: CanvasAnnotationStyle;
  onStyleChange: (style: CanvasAnnotationStyle) => void;
}

/** The pen's colour and stroke width: the trigger shows both, and a popover (the shared one: Escape, an outside press and focus return are its own) holds the two choices. */
export function CanvasStylePopover({ style, onStyleChange }: CanvasStylePopoverProps) {
  const { t } = useI18n();
  return (
    <div className="canvas-toolbar__split-button">
      <Popover
        label={t("canvas.toolbar.style")}
        placement="above"
        alignment="start"
        content={
          <div className="canvas-style-popover">
            <Select items={CANVAS_STYLE_COLORS.map(value => ({ value, label: value }))}
              value={style.color} onChange={color => onStyleChange({ ...style, color })} ariaLabel={t("canvas.toolbar.color")} />
            <Select items={CANVAS_STROKE_WIDTHS.map(value => ({ value: String(value), label: `${value}px` }))}
              value={String(style.strokeWidth)} onChange={value => onStyleChange({ ...style, strokeWidth: Number(value) })} ariaLabel={t("canvas.toolbar.strokeWidth")} />
          </div>
        }
      >
        <IconButton
          variant="ghost"
          className="canvas-toolbar__style-trigger"
          label={t("canvas.toolbar.style")}
          title={t("canvas.toolbar.style")}
          icon={<>
            <span className="canvas-style-trigger__swatch" data-functional-color style={{ background: style.color }} aria-hidden="true" />
            <span className="canvas-style-trigger__width" style={{ height: `${Math.min(8, Math.max(2, style.strokeWidth))}px` }} aria-hidden="true" />
          </>}
        />
      </Popover>
    </div>
  );
}
