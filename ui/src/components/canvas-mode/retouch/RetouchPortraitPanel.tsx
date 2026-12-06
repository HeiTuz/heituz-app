import { useState } from "react";
import { useI18n } from "../../../i18n";
import { portraitPanelLabels } from "../../../i18n/retouchPortraitPanel";
import { RetouchPortraitMaster } from "./RetouchPortraitMaster";
import { selectFace } from "../../../lib/retouch/recipe";
import type { SkinAdjustment, SkinKey, SkinScope } from "../../../lib/retouch/skinRecipe";
import { SKIN_SUPPORTED_KEYS } from "../../../lib/retouch/supportedKeys";
import { RetouchFacePicker } from "./RetouchFacePicker";
import { RetouchFaceShapeGroup } from "./RetouchFaceShapeGroup";
import { RetouchWaistGroup } from "./RetouchWaistGroup";
import { RetouchKeySlider } from "./RetouchKeySlider";
import { RetouchSection } from "./RetouchSection";
import { SKIN_ROWS, skinKeyHelps, skinKeyLabels } from "./skinRows";
import type { RetouchController } from "./useCanvasRetouch";
import { PORTRAIT_BLEMISH_KEYS, PORTRAIT_EYE_KEYS, PORTRAIT_MAKEUP_KEYS, PORTRAIT_SKIN_KEYS } from "./portraitVisibleKeys";

type PortraitGroup = "blemish" | "skin" | "face" | "eyes" | "makeup" | "body";
const SCOPES: readonly SkinScope[] = ["face", "all"];

export function RetouchPortraitPanel({ retouch }: { retouch: RetouchController }) {
  const { t, locale } = useI18n();
  const panel = portraitPanelLabels(locale);
  const { detection, recipe, setRecipe, applying } = retouch;
  const [opened, setOpened] = useState<Partial<Record<PortraitGroup, boolean>>>({ skin: true, face: true });
  const toggle = (group: PortraitGroup) => setOpened((current) => ({ ...current, [group]: !current[group] }));
  const faces = detection.result?.faces ?? [];
  const detectionReady = detection.status === "ready" && faces.length > 0 && Boolean(detection.result?.segmentation);
  const message = detection.status === "loading" ? t("canvas.retouch.faceDetecting")
    : detection.status === "unsupported" ? t("canvas.retouch.skinUnsupported")
      : detection.status === "failed" || (detectionReady && retouch.skinFailed) ? t("canvas.retouch.skinFailed")
        : detectionReady ? t("canvas.retouch.skinReady") : t("canvas.retouch.skinMissing");
  const skinDisabled = !detectionReady || applying;
  const setSkin = (patch: Partial<SkinAdjustment>) => setRecipe((current) => ({ ...current, skin: { ...current.skin, ...patch } }));
  const setSkinKey = (key: SkinKey, value: number) => setRecipe((current) => {
    const next = { ...current.skin };
    next[key] = value;
    return { ...current, skin: next };
  });
  const labels = skinKeyLabels(t);
  const helps = skinKeyHelps(t);
  const groupLabel = (title: string) => t("canvas.retouch.groupReset", { group: title });
  const keyGroup = (group: PortraitGroup, index: number, keys: readonly SkinKey[]) => (
    <RetouchSection title={panel.groups[index]} open={Boolean(opened[group])} disabled={skinDisabled}
      active={keys.some((key) => recipe.skin[key] !== 0)}
      resetLabel={groupLabel(panel.groups[index])}
      onToggle={() => toggle(group)}
      onReset={() => setRecipe((current) => {
        const next = { ...current.skin };
        for (const key of keys) next[key] = 0;
        return { ...current, skin: next };
      })}>
      {keys.map((key) => (
        <RetouchKeySlider key={key} label={labels[key]} help={helps[key]}
          value={recipe.skin[key]} min={0} max={100} disabled={skinDisabled}
          onChange={(value) => setSkinKey(key, value)} />
      ))}
    </RetouchSection>
  );
  return (
    <div className="canvas-retouch__section">
      <p className="canvas-retouch__hint" role="status">{message}</p>
      <RetouchFacePicker count={faces.length} selected={recipe.face.selected} onSelect={(selected) => setRecipe((current) => selectFace(current, selected))} />
      <RetouchPortraitMaster key={retouch.imageKey} retouch={retouch} />
      {keyGroup("blemish", 0, PORTRAIT_BLEMISH_KEYS)}
      <RetouchSection title={panel.groups[1]} open={Boolean(opened.skin)} disabled={skinDisabled}
        active={PORTRAIT_SKIN_KEYS.some((key) => recipe.skin[key] !== 0)}
        resetLabel={groupLabel(t("canvas.retouch.tabSkin"))}
        onToggle={() => toggle("skin")}
        onReset={() => setRecipe((current) => {
          const next = { ...current.skin };
          for (const key of PORTRAIT_SKIN_KEYS) next[key] = 0;
          return { ...current, skin: next };
        })}>
        <div className="canvas-retouch__channels" role="group" aria-label={t("canvas.retouch.skinScope")}>
          {SCOPES.map((scope) => (
            <button key={scope} type="button"
              className={"canvas-retouch__chip" + (recipe.skin.scope === scope ? " canvas-retouch__chip--active" : "")}
              aria-pressed={recipe.skin.scope === scope} disabled={skinDisabled}
              onClick={() => setSkin({ scope })}
            >{scope === "face" ? t("canvas.retouch.skinScopeFace") : t("canvas.retouch.skinScopeAll")}</button>
          ))}
        </div>
        <h3 className="canvas-retouch__heading">{panel.skinTexture}</h3>
        {SKIN_ROWS.skin.filter((row) => SKIN_SUPPORTED_KEYS.has(row.key) && PORTRAIT_SKIN_KEYS.includes(row.key)).map((row) => (
          <RetouchKeySlider key={row.key} label={labels[row.key]} help={helps[row.key] ?? t("canvas.retouch.skinAmountHelp")}
            value={recipe.skin[row.key]} min={row.min} max={row.max} disabled={skinDisabled}
            onChange={(value) => setSkinKey(row.key, value)} />
        ))}
      </RetouchSection>
      <RetouchFaceShapeGroup retouch={retouch} open={Boolean(opened.face)} onToggle={() => toggle("face")} />
      {keyGroup("eyes", 5, PORTRAIT_EYE_KEYS)}
      {keyGroup("makeup", 6, PORTRAIT_MAKEUP_KEYS)}
      <RetouchWaistGroup retouch={retouch} open={Boolean(opened.body)} onToggle={() => toggle("body")} />
    </div>
  );
}
