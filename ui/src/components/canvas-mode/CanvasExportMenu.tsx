import { useI18n } from "../../i18n";
import type { CanvasExportFormat } from "../../lib/canvas/exportRenderer";
import { PhosphorIcon } from "../icons/MenuIcons";
import { IconButton, Menu } from "../ui";

const ACTIONS = [
  { id: "png", kind: "export" },
  { id: "svg", kind: "export" },
  { id: "vector", kind: "trace" },
  { id: "pptx", kind: "export" },
] as const satisfies ReadonlyArray<
  | { id: CanvasExportFormat; kind: "export" }
  | { id: "vector"; kind: "trace" }
>;

/**
 * Export format picker for the canvas toolbar: an icon button that opens a menu of formats (the shared `Menu`: arrow keys, Escape and focus
 * return are its own). The list opens upward, because the toolbar floats at the bottom of the canvas.
 */
export function CanvasExportMenu({
  onExport,
  onTrace,
  disabled,
  isExporting,
}: {
  onExport: (format: CanvasExportFormat) => void;
  onTrace: () => void;
  disabled: boolean;
  isExporting: boolean;
}) {
  const { t } = useI18n();
  return (
    <div className="canvas-export-menu">
      <Menu
        label={t("canvas.toolbar.exportFormat")}
        placement="above"
        alignment="end"
        items={ACTIONS.map((action) => ({
          id: action.id,
          label: t(`canvas.toolbar.exportAs.${action.id}`),
          onSelect: () => {
            if (action.kind === "trace") onTrace();
            else onExport(action.id);
          },
        }))}
        renderTrigger={(props) => (
          <IconButton
            {...props}
            variant="ghost"
            label={t("canvas.toolbar.export")}
            title={t("canvas.toolbar.export")}
            disabled={disabled || isExporting}
            aria-busy={isExporting || undefined}
            icon={<PhosphorIcon name="download-simple" className="canvas-toolbar__icon" />}
          />
        )}
      />
    </div>
  );
}
