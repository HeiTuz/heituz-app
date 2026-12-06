import type { ComponentType } from "react";
import type { CanvasTool } from "../../types/canvas";
import { useI18n } from "../../i18n";
import { IconButton, Kbd, Menu, type MenuItem } from "../ui";
import { CheckIcon } from "../controls/CheckIcon";

export interface CanvasToolOption {
  id: Exclude<CanvasTool, "eraser">;
  shortcut: string;
  label: string;
  icon: ComponentType;
}

interface CanvasToolPickerProps {
  tools: readonly CanvasToolOption[];
  activeTool: CanvasTool;
  onToolChange: (tool: CanvasTool) => void;
}

/** The pen, box, arrow, memo and select tools behind one button that shows the active one; the list is a menu (the current tool carries a check). */
export function CanvasToolPicker({ tools, activeTool, onToolChange }: CanvasToolPickerProps) {
  const { t } = useI18n();
  const active = tools.find((tool) => tool.id === activeTool) ?? tools[0];
  const ActiveIcon = active.icon;
  const items: MenuItem[] = tools.map((tool) => {
    const Icon = tool.icon;
    return {
      id: tool.id,
      label: tool.label,
      icon: activeTool === tool.id ? <CheckIcon /> : <Icon />,
      shortcut: <Kbd keys={tool.shortcut} />,
      onSelect: () => onToolChange(tool.id),
    };
  });
  const name = `${active.label} (${active.shortcut})`;
  return (
    <div className="canvas-tool-picker">
      <Menu
        label={t("canvas.toolbar.label")}
        placement="above"
        alignment="start"
        menuWidth={200}
        items={items}
        renderTrigger={(props) => (
          <IconButton
            {...props}
            variant="ghost"
            className="canvas-tool-picker__trigger"
            label={name}
            title={name}
            aria-pressed={activeTool !== "eraser"}
            icon={<><ActiveIcon /><span className="canvas-toolbar__shortcut" aria-hidden="true">{active.shortcut}</span></>}
          />
        )}
      />
    </div>
  );
}
