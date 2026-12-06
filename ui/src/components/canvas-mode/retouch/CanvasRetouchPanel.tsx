import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useI18n } from "../../../i18n";
import { sidebarLabels } from "../../../i18n/retouchSidebar";
import { retouchFaceText } from "../../../i18n/uiRetouchFace";
import { editSessionText } from "../../../i18n/uiEditSession";
import { Notice } from "../../ui";
import { CloseIcon, ResetIcon } from "./RetouchIcons";
import { EditFollowUp } from "../../edit/EditFollowUp";
import { RetouchViewBar } from "./RetouchViewBar";
import { RetouchPortraitPanel } from "./RetouchPortraitPanel";
import { RetouchLocalTab } from "./RetouchLocalTab";
import { RetouchGlobalPanel } from "./RetouchGlobalPanel";
import { RetouchSideRail } from "./RetouchSideRail";
import { HistogramView } from "./HistogramView";
import { panelOfTab, resetPanelSections } from "./retouchPanelModel";
import { RetouchPresetsPanel } from "./RetouchPresetsPanel";
import { RetouchBrushControls } from "./RetouchBrushControls";
import { RetouchSection } from "./RetouchSection";
import { usePhotoPresets, type PresetController } from "./usePhotoPresets";
import { RetouchGestureContext } from "./retouchGesture";
import type { RetouchController } from "./useCanvasRetouch";

type Translate = (key: string, vars?: Record<string, string | number>) => string;

function statusMessage(retouch: RetouchController, t: Translate): string | null {
  switch (retouch.status) {
    case "unsupported": return t("canvas.retouch.unsupported");
    case "source-failed": return t("canvas.retouch.sourceFailed");
    case "lost": return t("canvas.retouch.contextLost");
    case "loading": return t("canvas.retouch.loading");
    case "too-large": return retouch.tooLarge
      ? t("canvas.retouch.tooLarge", { w: retouch.tooLarge.width, h: retouch.tooLarge.height, max: retouch.tooLarge.max }) : null;
    default: return null;
  }
}

function PanelHeader({ retouch, hideClose, presetsOpen }: { retouch: RetouchController; hideClose: boolean; presetsOpen: boolean }) {
  const { t, locale } = useI18n();
  return <header className="canvas-retouch__header">
    <h2 className="canvas-retouch__title">{presetsOpen ? t("photoEdit.presets") : sidebarLabels(locale)[panelOfTab(retouch.tab)]}</h2>
    <RetouchViewBar retouch={retouch} />
    <button type="button" className="canvas-retouch__chip canvas-retouch__reset"
      aria-label={t("canvas.retouch.resetAll")} title={t("canvas.retouch.resetAll")}
      disabled={retouch.neutral || retouch.applying} onClick={retouch.resetByUser}><ResetIcon /></button>
    {hideClose ? null : (
      <button type="button" className="canvas-retouch__close" aria-label={t("canvas.retouch.close")}
        title={t("canvas.retouch.close")} onClick={() => void retouch.close()}><CloseIcon /></button>
    )}
  </header>;
}

function PanelFooter({ retouch, usable, presetsOpen }: { retouch: RetouchController; usable: boolean; presetsOpen: boolean }) {
  const { t, locale } = useI18n();
  return <footer className="canvas-retouch__footer">
    <button type="button" className="canvas-retouch__chip" disabled={!usable || retouch.applying || presetsOpen}
      onClick={() => resetPanelSections(retouch, panelOfTab(retouch.tab))}>{t("canvas.retouch.resetTab")}</button>
    <button type="button" className="canvas-retouch__apply" title={retouch.showOriginal ? retouchFaceText(locale, "applyOriginalShown") : undefined}
      disabled={!usable || retouch.neutral || retouch.applying || retouch.showOriginal || retouch.skinWaiting}
      onClick={() => void retouch.apply()}>{retouch.applying ? t("canvas.retouch.applying") : t("canvas.retouch.apply")}</button>
  </footer>;
}

function PanelBody({ retouch, presets, presetsOpen, sections }: { retouch: RetouchController; presets: PresetController; presetsOpen: boolean; sections?: ReactNode }) {
  const { t, locale } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  const panel = panelOfTab(retouch.tab);
  const labels = sidebarLabels(locale);
  useEffect(() => { if (ref.current) ref.current.scrollTop = 0; }, [panel]);
  useEffect(() => {
    const body = ref.current;
    if (!body) return undefined;
    const update = () => {
      body.toggleAttribute("data-more-above", body.scrollTop > 2);
      body.toggleAttribute("data-more-below", body.scrollTop + body.clientHeight < body.scrollHeight - 2);
    };
    update();
    body.addEventListener("scroll", update, { passive: true });
    const resize = new ResizeObserver(update);
    resize.observe(body);
    const mutation = new MutationObserver(update);
    mutation.observe(body, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden", "open"] });
    return () => { body.removeEventListener("scroll", update); resize.disconnect(); mutation.disconnect(); };
  }, []);
  return <div ref={ref} className="canvas-retouch__body" inert={!sections && retouch.status !== "ready"}>
    {sections}
    <div id="retouch-color-panel" inert={retouch.status !== "ready"} role="tabpanel" aria-label={labels.color} aria-labelledby="retouch-color-tab" hidden={presetsOpen || panel !== "color"}>
      <RetouchGlobalPanel retouch={retouch} />
    </div>
    <div id="retouch-locals-panel" inert={retouch.status !== "ready"} role="tabpanel" aria-label={labels.locals} aria-labelledby="retouch-locals-tab" hidden={presetsOpen || panel !== "locals"}>
      <details className="canvas-retouch__group">
        <summary className="canvas-retouch__group-toggle">{t("canvas.retouch.histogramAria")}</summary>
        <HistogramView histogram={retouch.histogram} channel="rgb" label={t("canvas.retouch.histogramAria")} />
      </details>
      <RetouchLocalTab retouch={retouch} erase={retouch.erase} setErase={retouch.setErase} />
    </div>
    <div id="retouch-portrait-panel" inert={retouch.status !== "ready"} role="tabpanel" aria-label={labels.portrait} aria-labelledby="retouch-portrait-tab" hidden={presetsOpen || panel !== "portrait"}>
      <Notice tone="info" className="canvas-retouch__beta" title={editSessionText(locale, "betaTitle")}>{editSessionText(locale, "betaBody")}</Notice>
      <RetouchPortraitPanel retouch={retouch} />
      <RetouchSection title={t("canvas.retouch.brushModes")} open={retouch.brushOpen} disabled={retouch.applying}
        active={retouch.recipe.brush.length > 0} resetLabel={t("canvas.retouch.groupReset", { group: t("canvas.retouch.brushModes") })}
        onToggle={() => retouch.setBrushOpen(!retouch.brushOpen)}
        onReset={() => retouch.setRecipe((current) => ({ ...current, brush: [] }))}>
        <RetouchBrushControls retouch={retouch} />
      </RetouchSection>
    </div>
    <div id="retouch-presets-panel" inert={retouch.status !== "ready"} role="tabpanel" aria-label={t("photoEdit.presets")} aria-labelledby="retouch-presets-tab" hidden={!presetsOpen}>
      {presetsOpen ? <RetouchPresetsPanel controller={presets} applying={retouch.applying} /> : null}
    </div>
  </div>;
}

export function CanvasRetouchPanel({ retouch, hideClose = false, sections }: { retouch: RetouchController; hideClose?: boolean; sections?: ReactNode }) {
  const { t } = useI18n();
  const presets = usePhotoPresets(retouch);
  const [presetsOpen, setPresetsOpen] = useState(false);
  if (!retouch.open) return null;
  const message = statusMessage(retouch, t);
  const swallow = (event: KeyboardEvent) => {
    event.stopPropagation();
    if (event.key === "Escape" && !hideClose) void retouch.close();
  };
  return <RetouchGestureContext.Provider value={retouch.gesture}><aside className="canvas-retouch" aria-label={t("canvas.retouch.panelAria")}
    onKeyDown={swallow} onKeyUp={(event) => event.stopPropagation()}
    onMouseDown={(event) => event.stopPropagation()} onWheel={(event) => event.stopPropagation()}>
    <div className="canvas-retouch__main">
      <PanelHeader retouch={retouch} hideClose={hideClose} presetsOpen={presetsOpen} />
      {message ? <p className="canvas-retouch__notice" role="status">{message}</p> : null}
      <PanelBody retouch={retouch} presets={presets} presetsOpen={presetsOpen} sections={sections} />
      {retouch.applied ? <EditFollowUp item={retouch.applied} /> : null}
      <PanelFooter retouch={retouch} usable={retouch.status === "ready"} presetsOpen={presetsOpen} />
    </div>
    <RetouchSideRail retouch={retouch} presetsOpen={presetsOpen} setPresetsOpen={setPresetsOpen} />
  </aside></RetouchGestureContext.Provider>;
}
