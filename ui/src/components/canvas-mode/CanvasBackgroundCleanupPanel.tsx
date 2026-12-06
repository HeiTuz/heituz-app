import { NumberSelect } from "../controls/NumberSelect";
import { useEffect, useRef, useState } from "react";
import type { BackgroundRemovalStats } from "../../lib/canvas/backgroundRemoval";
import type {
  CanvasBackgroundCleanupIntent,
  CanvasBackgroundCleanupTool,
} from "../../types/canvas";
import { useI18n } from "../../i18n";
import { InfoTip } from "../controls/InfoTip";
import { SegmentedControl } from "./SegmentedControl";
import { PhosphorIcon } from "../icons/MenuIcons";
import { Button, IconButton } from "../ui";

interface CanvasBackgroundCleanupPanelProps {
  seedCount: number;
  tolerance: number;
  stats: BackgroundRemovalStats | null;
  hasPreview: boolean;
  isPickingSeed: boolean;
  intent: CanvasBackgroundCleanupIntent;
  tool: CanvasBackgroundCleanupTool;
  brushRadius: number;
  isPreviewing: boolean;
  isApplying: boolean;
  keepOpen?: boolean;
  disabled?: boolean;
  onAutoSample: () => void;
  onPickSeed: () => void;
  onIntentChange: (intent: CanvasBackgroundCleanupIntent) => void;
  onToolChange: (tool: CanvasBackgroundCleanupTool) => void;
  onBrushRadiusChange: (value: number) => void;
  onToleranceChange: (value: number) => void;
  onPreview: () => void;
  onApply: () => void;
  onReset: () => void;
}

export function CanvasBackgroundCleanupPanel({
  seedCount,
  tolerance,
  stats,
  hasPreview,
  isPickingSeed,
  intent,
  tool,
  brushRadius,
  isPreviewing,
  isApplying,
  keepOpen,
  disabled,
  onAutoSample,
  onPickSeed,
  onIntentChange,
  onToolChange,
  onBrushRadiusChange,
  onToleranceChange,
  onPreview,
  onApply,
  onReset,
}: CanvasBackgroundCleanupPanelProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const removed = stats ? Math.round(stats.removedPercent * 1000) / 10 : 0;
  const active = isPickingSeed || tool === "brush";

  useEffect(() => {
    if (!open) return undefined;
    const handlePointerDown = (event: PointerEvent) => {
      if (keepOpen) return;
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener("pointerdown", handlePointerDown);
    return () => window.removeEventListener("pointerdown", handlePointerDown);
  }, [keepOpen, open]);

  return (
    <div className="canvas-toolbar__cleanup" ref={ref}>
      <IconButton
        variant="ghost"
        className={open || hasPreview ? "canvas-toolbar__button--active" : undefined}
        onClick={() => setOpen((value) => !value)}
        disabled={disabled}
        aria-expanded={open}
        label={t("canvas.toolbar.cleanup")}
        title={t("canvas.toolbar.cleanup")}
        icon={<CleanupIcon />}
      />
      {open ? (
        <div className="canvas-toolbar__cleanup-panel" role="group" aria-label={t("canvas.toolbar.cleanup")}>
          <div className="canvas-toolbar__cleanup-row">
            <span className="canvas-toolbar__cleanup-title">{t("canvas.toolbar.cleanup")}</span>
            <span className="canvas-toolbar__cleanup-meta">
              {t("canvas.toolbar.cleanupSeedCount", { n: seedCount })}
            </span>
          </div>
          <SegmentedControl
            label={t("canvas.toolbar.cleanupMark")}
            value={intent}
            options={[
              { value: "remove", label: t("canvas.toolbar.cleanupRemove") },
              { value: "preserve", label: t("canvas.toolbar.cleanupPreserve") },
            ]}
            onChange={onIntentChange}
          />
          <SegmentedControl
            label={t("canvas.toolbar.cleanupInput")}
            value={tool}
            options={[
              { value: "click", label: t("canvas.toolbar.cleanupClick") },
              { value: "brush", label: t("canvas.toolbar.cleanupBrush") },
            ]}
            onChange={onToolChange}
          />
          <label className="canvas-toolbar__cleanup-slider">
            <span>{t("canvas.toolbar.cleanupTolerance")}</span>
            <NumberSelect min={0} max={96} value={tolerance} onChange={onToleranceChange} ariaLabel={t("canvas.toolbar.cleanupTolerance")} />
            <output>{tolerance}</output>
          </label>
          {tool === "brush" ? (
            <label className="canvas-toolbar__cleanup-slider">
              <span>{t("canvas.toolbar.cleanupBrushSize")}</span>
              <NumberSelect min={0.006} max={0.06} step={0.002} value={brushRadius} onChange={onBrushRadiusChange} ariaLabel={t("canvas.toolbar.cleanupBrushSize")} />
              <output>{Math.round(brushRadius * 1000)}</output>
            </label>
          ) : null}
          <div className="canvas-toolbar__cleanup-actions">
            <Button size="sm" onClick={onAutoSample}>{t("canvas.toolbar.cleanupAutoSample")}</Button>
            <Button size="sm" variant={isPickingSeed ? "primary" : "secondary"} aria-pressed={isPickingSeed} onClick={onPickSeed}>
              {active ? t("canvas.toolbar.cleanupActive") : t("canvas.toolbar.cleanupPickSeed")}
            </Button>
          </div>
          <div className="canvas-toolbar__cleanup-actions">
            <Button size="sm" onClick={onPreview} disabled={isPreviewing || seedCount === 0}>
              {isPreviewing ? t("canvas.toolbar.cleanupPreviewing") : t("canvas.toolbar.cleanupPreview")}
            </Button>
            <Button size="sm" variant="primary" onClick={onApply} disabled={isApplying || (!hasPreview && seedCount === 0)}>
              {isApplying ? t("canvas.toolbar.cleanupApplying") : t("canvas.toolbar.cleanupApply")}
            </Button>
            <Button size="sm" onClick={onReset} disabled={!hasPreview && seedCount === 0}>
              {t("canvas.toolbar.cleanupReset")}
            </Button>
          </div>
          {active ? (
            <div className="canvas-toolbar__cleanup-status canvas-toolbar__cleanup-status--active">
              {tool === "brush" ? t("canvas.toolbar.cleanupBrushHint") : t("canvas.toolbar.cleanupPickHint")}
            </div>
          ) : stats && !hasPreview ? (
            <div className="canvas-toolbar__cleanup-status canvas-toolbar__cleanup-status--active">
              <InfoTip label={t("canvas.toolbar.cleanup")}>{t("canvas.toolbar.cleanupMaskHint")}</InfoTip>
            </div>
          ) : null}
          {stats ? (
            <div className="canvas-toolbar__cleanup-status">
              {t("canvas.toolbar.cleanupRemoved", { n: removed })}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function CleanupIcon() {
  return <PhosphorIcon name="sparkles" className="canvas-toolbar__icon" />;
}
