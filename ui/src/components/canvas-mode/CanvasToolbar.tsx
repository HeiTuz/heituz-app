import type { ReactNode } from "react";
import type {
  CanvasAnnotationStyle,
  CanvasBackgroundCleanupIntent,
  CanvasBackgroundCleanupTool,
  CanvasEraserMode,
  CanvasExportBackground,
  CanvasTool,
  HexColor,
} from "../../types/canvas";
import type { BackgroundRemovalStats } from "../../lib/canvas/backgroundRemoval";
import { useI18n } from "../../i18n";
import { CanvasBackgroundControl } from "./CanvasBackgroundControl";
import { CanvasBackgroundCleanupPanel } from "./CanvasBackgroundCleanupPanel";
import { CanvasExportMenu } from "./CanvasExportMenu";
import type { CanvasExportFormat } from "../../lib/canvas/exportRenderer";
import { CanvasStylePopover } from "./CanvasStylePopover";
import { CanvasToolPicker } from "./CanvasToolPicker";
import { CheckIcon } from "../controls/CheckIcon";
import { IconButton, Menu, Toolbar } from "../ui";
import {
  HandIcon,
  PenIcon,
  BoxIcon,
  ArrowIcon,
  MemoIcon,
  EraserIcon,
  ChevronUpIcon,
  ApplyIcon,
  TrashIcon,
  UndoIcon,
  RedoIcon,
  MaskIcon,
  TransparencyIcon,
} from "./CanvasToolbarIcons";

type AnnotationTool = CanvasTool;

interface CanvasToolbarProps {
  activeTool: AnnotationTool;
  hasAnnotations?: boolean;
  hasExportableContent?: boolean;
  onToolChange: (tool: AnnotationTool) => void;
  eraserMode?: CanvasEraserMode;
  onEraserModeChange?: (mode: CanvasEraserMode) => void;
  style: CanvasAnnotationStyle;
  onStyleChange: (style: CanvasAnnotationStyle) => void;
  onClear: () => void;
  onApply?: () => void;
  onRevertAnnotations?: () => void;
  onExport?: (format: CanvasExportFormat) => void;
  onTrace?: () => void;
  onUndo?: () => void;
  onRedo?: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
  onDeleteSelected?: () => void;
  selectedCount?: number;
  onEditWithMask?: () => void;
  canEditWithMask?: boolean;
  isEditingWithMask?: boolean;
  onGptTransparency?: () => void;
  isTransparencyRunning?: boolean;
  isApplying?: boolean;
  isExporting?: boolean;
  exportBackground?: CanvasExportBackground;
  exportMatteColor?: HexColor;
  onExportBackgroundChange?: (mode: CanvasExportBackground) => void;
  onExportMatteColorChange?: (color: HexColor) => void;
  cleanupTolerance?: number;
  cleanupSeedCount?: number;
  cleanupStats?: BackgroundRemovalStats | null;
  cleanupHasPreview?: boolean;
  isCleanupPickingSeed?: boolean;
  isCleanupActive?: boolean;
  cleanupIntent?: CanvasBackgroundCleanupIntent;
  cleanupTool?: CanvasBackgroundCleanupTool;
  cleanupBrushRadius?: number;
  isCleanupPreviewing?: boolean;
  isCleanupApplying?: boolean;
  onCleanupAutoSample?: () => void;
  onCleanupPickSeed?: () => void;
  onCleanupIntentChange?: (intent: CanvasBackgroundCleanupIntent) => void;
  onCleanupToolChange?: (tool: CanvasBackgroundCleanupTool) => void;
  onCleanupBrushRadiusChange?: (value: number) => void;
  onCleanupToleranceChange?: (value: number) => void;
  onCleanupPreview?: () => void;
  onCleanupApply?: () => void;
  onCleanupReset?: () => void;
  retouchSlot?: ReactNode;
}

export function CanvasToolbar({
  activeTool,
  hasAnnotations,
  hasExportableContent,
  onToolChange,
  eraserMode = "object",
  onEraserModeChange,
  style,
  onStyleChange,
  onClear,
  onApply,
  onRevertAnnotations,
  onExport,
  onTrace,
  onUndo,
  onRedo,
  canUndo,
  canRedo,
  onDeleteSelected,
  selectedCount = 0,
  onEditWithMask,
  canEditWithMask,
  isEditingWithMask,
  onGptTransparency,
  isTransparencyRunning,
  isApplying,
  isExporting,
  exportBackground = "alpha",
  exportMatteColor = "#ffffff",
  onExportBackgroundChange,
  onExportMatteColorChange,
  cleanupTolerance = 28,
  cleanupSeedCount = 0,
  cleanupStats = null,
  cleanupHasPreview = false,
  isCleanupPickingSeed = false,
  isCleanupActive = false,
  cleanupIntent = "remove",
  cleanupTool = "click",
  cleanupBrushRadius = 0.018,
  isCleanupPreviewing = false,
  isCleanupApplying = false,
  onCleanupAutoSample,
  onCleanupPickSeed,
  onCleanupIntentChange,
  onCleanupToolChange,
  onCleanupBrushRadiusChange,
  onCleanupToleranceChange,
  onCleanupPreview,
  onCleanupApply,
  onCleanupReset,
  retouchSlot,
}: CanvasToolbarProps) {
  const { t } = useI18n();
  const canClear = hasAnnotations ?? false;
  const canExport = hasExportableContent ?? canClear;
  const eraserLabel = eraserMode === "object"
    ? t("canvas.toolbar.objectEraser")
    : t("canvas.toolbar.brushEraser");

  const tools = [
    { id: "select", shortcut: "1", label: t("canvas.toolbar.select"), icon: HandIcon },
    { id: "pen", shortcut: "2", label: t("canvas.toolbar.pen"), icon: PenIcon },
    { id: "box", shortcut: "3", label: t("canvas.toolbar.box"), icon: BoxIcon },
    { id: "arrow", shortcut: "4", label: t("canvas.toolbar.arrow"), icon: ArrowIcon },
    { id: "memo", shortcut: "5", label: t("canvas.toolbar.memo"), icon: MemoIcon },
  ] as const;

  const selectEraserMode = (mode: CanvasEraserMode) => {
    onEraserModeChange?.(mode);
    onToolChange("eraser");
  };

  const eraserOn = activeTool === "eraser";
  return (
    <Toolbar className="canvas-toolbar" label={t("canvas.toolbar.label")} size="sm" gap={0.5} startContent={<>
      <CanvasToolPicker tools={tools} activeTool={activeTool} onToolChange={onToolChange} />
      <CanvasStylePopover style={style} onStyleChange={onStyleChange} />
      <div className={`canvas-toolbar__split-button${eraserOn ? " canvas-toolbar__split-button--active" : ""}`}>
        <IconButton
          variant="ghost"
          className="canvas-toolbar__button--split-main"
          onClick={() => onToolChange("eraser")}
          label={`${eraserLabel} (6)`}
          title={`${eraserLabel} (6)`}
          aria-pressed={eraserOn}
          icon={<><EraserIcon /><span className="canvas-toolbar__shortcut" aria-hidden="true">6</span></>}
        />
        <Menu
          label={t("canvas.toolbar.eraserMenu")}
          placement="above"
          alignment="start"
          items={(["object", "brush"] as const).map((mode) => ({
            id: mode,
            label: t(mode === "object" ? "canvas.toolbar.objectEraser" : "canvas.toolbar.brushEraser"),
            icon: eraserMode === mode ? <CheckIcon /> : undefined,
            onSelect: () => selectEraserMode(mode),
          }))}
          renderTrigger={(props) => (
            <IconButton {...props} variant="ghost" className="canvas-toolbar__button--split-menu" label={t("canvas.toolbar.eraserMenu")} title={t("canvas.toolbar.eraserMenu")} icon={<ChevronUpIcon />} />
          )}
        />
      </div>
      <span className="canvas-toolbar__divider" aria-hidden="true" />
      {onApply ? (
        <IconButton
          variant="primary"
          className={isApplying ? "canvas-toolbar__button--busy" : undefined}
          onClick={onApply}
          disabled={!canClear || isApplying}
          label={t("canvas.toolbar.apply")}
          title={t("canvas.toolbar.apply")}
          icon={<ApplyIcon />}
        />
      ) : null}
      {onRevertAnnotations ? (
        <IconButton variant="ghost" onClick={onRevertAnnotations} disabled={isApplying} label={t("canvas.revert.action")} title={t("canvas.revert.action")} icon={<UndoIcon />} />
      ) : null}
      {onEditWithMask ? (
        <IconButton
          variant="primary"
          className={`canvas-toolbar__button--mask${isEditingWithMask ? " canvas-toolbar__button--busy" : ""}`}
          onClick={onEditWithMask}
          disabled={!canEditWithMask || isEditingWithMask}
          label={canEditWithMask ? t("canvas.toolbar.editMask") : t("canvas.toolbar.editMaskDisabled")}
          title={canEditWithMask ? t("canvas.toolbar.editMask") : t("canvas.toolbar.editMaskDisabled")}
          icon={<MaskIcon />}
        />
      ) : null}
      {onUndo ? (
        <IconButton variant="ghost" onClick={onUndo} disabled={!canUndo} label={t("canvas.toolbar.undo")} title={t("canvas.toolbar.undo")} icon={<UndoIcon />} />
      ) : null}
      {onRedo ? (
        <IconButton variant="ghost" onClick={onRedo} disabled={!canRedo} label={t("canvas.toolbar.redo")} title={t("canvas.toolbar.redo")} icon={<RedoIcon />} />
      ) : null}
      {onDeleteSelected ? (
        <IconButton variant="ghost" className="canvas-toolbar__button--danger" onClick={onDeleteSelected} disabled={selectedCount === 0} label={t("canvas.toolbar.deleteSelected")} title={t("canvas.toolbar.deleteSelected")} icon={<TrashIcon />} />
      ) : null}
      {onExport && onExportBackgroundChange && onExportMatteColorChange ? (
        <CanvasBackgroundControl
          mode={exportBackground}
          matteColor={exportMatteColor}
          onModeChange={onExportBackgroundChange}
          onMatteColorChange={onExportMatteColorChange}
        />
      ) : null}
      {onCleanupAutoSample &&
      onCleanupPickSeed &&
      onCleanupIntentChange &&
      onCleanupToolChange &&
      onCleanupBrushRadiusChange &&
      onCleanupToleranceChange &&
      onCleanupPreview &&
      onCleanupApply &&
      onCleanupReset ? (
        <CanvasBackgroundCleanupPanel
          seedCount={cleanupSeedCount}
          tolerance={cleanupTolerance}
          stats={cleanupStats}
          hasPreview={cleanupHasPreview}
          isPickingSeed={isCleanupPickingSeed}
          intent={cleanupIntent}
          tool={cleanupTool}
          brushRadius={cleanupBrushRadius}
          isPreviewing={isCleanupPreviewing}
          isApplying={isCleanupApplying}
          keepOpen={isCleanupActive}
          disabled={isApplying || isExporting}
          onAutoSample={onCleanupAutoSample}
          onPickSeed={onCleanupPickSeed}
          onIntentChange={onCleanupIntentChange}
          onToolChange={onCleanupToolChange}
          onBrushRadiusChange={onCleanupBrushRadiusChange}
          onToleranceChange={onCleanupToleranceChange}
          onPreview={onCleanupPreview}
          onApply={onCleanupApply}
          onReset={onCleanupReset}
        />
      ) : null}
      {retouchSlot}
      {onGptTransparency ? (
        <IconButton
          variant="ghost"
          className={`canvas-toolbar__button--transparency${isTransparencyRunning ? " canvas-toolbar__button--busy" : ""}`}
          onClick={onGptTransparency}
          disabled={isTransparencyRunning || isApplying || isEditingWithMask}
          label={t("canvas.toolbar.gptTransparency")}
          title={t("canvas.toolbar.gptTransparencyHint")}
          icon={isTransparencyRunning ? <span className="canvas-toolbar__spinner" aria-hidden="true" /> : <TransparencyIcon />}
        />
      ) : null}
      {onExport && onTrace ? (
        <CanvasExportMenu
          onExport={onExport}
          onTrace={onTrace}
          disabled={!canExport}
          isExporting={Boolean(isExporting)}
        />
      ) : null}
      <IconButton variant="ghost" className="canvas-toolbar__button--danger" onClick={onClear} disabled={!canClear} label={t("canvas.toolbar.clear")} title={t("canvas.toolbar.clear")} icon={<TrashIcon />} />
    </>} />
  );
}
