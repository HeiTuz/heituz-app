import { useMemo, useState } from "react";
import { useI18n } from "../../../i18n";
import { portraitLabels } from "../../../i18n/retouchPortrait";
import { portraitPanelLabels } from "../../../i18n/retouchPortraitPanel";
import { FACE_SUPPORTED_KEYS } from "../../../lib/retouch/supportedKeys";
import { faceGroupLabels } from "./faceRows";
import { RetouchFaceKeyRow } from "./RetouchFaceKeyRow";
import { resetFaceKeys } from "../../../lib/retouch/faceKeys";
import { selectFace } from "../../../lib/retouch/recipe";
import { RetouchFacePicker } from "./RetouchFacePicker";
import { retouchFaceText } from "../../../i18n/uiRetouchFace";
import {
  UNAVAILABLE_TEXT, analyseFaces, canRetryDetection, chipReasons, faceRowsReady, selectedFaceNotice,
} from "./faceStatusModel";
import { RetouchSection } from "./RetouchSection";
import type { RetouchController } from "./useCanvasRetouch";
import { PORTRAIT_FACE_SUBTABS, type PortraitFaceSubTabId } from "./portraitVisibleKeys";

const GROUP_KEYS = PORTRAIT_FACE_SUBTABS.flatMap((tab) => tab.keys).filter((key) => FACE_SUPPORTED_KEYS.has(key));

export function RetouchFaceShapeGroup({ retouch, open, onToggle }: { retouch: RetouchController; open: boolean; onToggle: () => void }) {
  const { t, locale } = useI18n();
  const parts = portraitLabels(locale);
  const { detection, recipe, setRecipe, applying } = retouch;
  const [subTab, setSubTab] = useState<PortraitFaceSubTabId>("shape");
  const face = recipe.face;
  const faces = detection.result?.faces ?? [];
  const analysis = useMemo(() => analyseFaces({ status: detection.status, result: detection.result }), [detection.status, detection.result]);
  const { view } = analysis;
  // The tools need a usable face; the sliders also need the selected one to be adjustable (its reason is said under the chips).
  const available = view.kind === "ready";
  const ready = faceRowsReady(analysis, face.selected);
  const selectedNotice = available ? selectedFaceNotice(analysis.faces, face.selected, locale) : null;
  const message = view.kind === "detecting" ? t("canvas.retouch.faceDetecting")
    : view.kind === "unsupported" ? t("canvas.retouch.faceUnsupported")
      : view.kind === "failed" ? t("canvas.retouch.faceFailed")
        : view.kind === "ready" ? t("canvas.retouch.faceReady") : retouchFaceText(locale, UNAVAILABLE_TEXT[view.reason]);
  const groupLabels = faceGroupLabels(t);
  const subLabels: Record<PortraitFaceSubTabId, string> = { shape: groupLabels.shape, ratio: t("canvas.retouch.fgRatio"), brows: groupLabels.brows, eyes: groupLabels.eyes, nose: groupLabels.nose, mouth: groupLabels.mouth, portrait: groupLabels.portrait };
  const visible = PORTRAIT_FACE_SUBTABS.map((tab) => ({ ...tab, keys: tab.keys.filter((key) => FACE_SUPPORTED_KEYS.has(key)) }))
    .filter((tab) => tab.keys.length > 0);
  const active = visible.find((tab) => tab.id === subTab) ?? visible[0];
  const groupActive = GROUP_KEYS.some((key) => face.values[key] !== 0 || (face.right[key] ?? 0) !== 0);
  const title = portraitPanelLabels(locale).groups[2];
  return (
    <RetouchSection title={title} open={open} disabled={!available || applying} active={groupActive}
      resetLabel={t("canvas.retouch.groupReset", { group: title })}
      onToggle={onToggle}
      onReset={() => setRecipe((current) => ({ ...current, face: resetFaceKeys(current.face, GROUP_KEYS) }))}>
      <p className="canvas-retouch__hint" role="status">{message}</p>
      {canRetryDetection(view) ? (
        <button type="button" className="canvas-retouch__chip" disabled={applying} onClick={retouch.retryDetection}>{retouchFaceText(locale, "retryDetect")}</button>
      ) : null}
      <RetouchFacePicker count={faces.length} selected={face.selected} reasons={chipReasons(analysis.faces, locale)}
        onSelect={(selected) => setRecipe((current) => selectFace(current, selected))} />
      {selectedNotice ? <p className="canvas-retouch__hint" role="status">{selectedNotice}</p> : null}
      {visible.length === 0 ? <p className="canvas-retouch__hint">{t("canvas.retouch.noControls")}</p> : (
        <>
          <div className="canvas-retouch__subtabs" role="group" aria-label={parts.parts}>
            {visible.map((tab) => (
              <button key={tab.id} type="button"
                className={"canvas-retouch__chip" + (tab.id === active?.id ? " canvas-retouch__chip--active" : "")}
                aria-pressed={tab.id === active?.id}
                onClick={() => setSubTab(tab.id)}
              >{subLabels[tab.id]}</button>
            ))}
          </div>
          {(active?.keys ?? []).map((key) => <RetouchFaceKeyRow key={key} retouch={retouch} name={key} ready={ready} />)}
          {active?.id === "shape" ? <p className="canvas-retouch__hint" data-testid="face-shape-pending">{t("canvas.retouch.faceShapePending")}</p> : null}
        </>
      )}
    </RetouchSection>
  );
}
