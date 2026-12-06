import { useMemo } from "react";
import { useI18n } from "../../../i18n";
import { portraitLabels } from "../../../i18n/retouchPortrait";
import { portraitPanelLabels } from "../../../i18n/retouchPortraitPanel";
import { waistLabels } from "../../../i18n/retouchWaist";
import { bodySliderAvailable, type BodySliderKey } from "../../../lib/retouch/bodyAvailability";
import { waistContourAvailable } from "../../../lib/retouch/waistContour";
import { RetouchKeySlider } from "./RetouchKeySlider";
import { BODY_BLOB_MIN, BODY_LOCAL_KEYS } from "../../../lib/retouch/bodyBlobs";
import { resetFaceKeys, type FaceKey } from "../../../lib/retouch/faceKeys";
import { analyseFaces, faceRowsReady } from "./faceStatusModel";
import { RetouchFaceKeyRow } from "./RetouchFaceKeyRow";
import { RetouchSection } from "./RetouchSection";
import type { RetouchController } from "./useCanvasRetouch";

// Face keys (they need the selected face) that belong with the body sliders: the reference lists the neck sides in this group.
const BODY_FACE_KEYS: readonly FaceKey[] = ["neckLeft", "neckRight"];
// Recipes made when the head size was the face key headZoom may still carry it: it has no row here, but the group reset and the active mark cover it.
const OWNED_FACE_KEYS: readonly FaceKey[] = [...BODY_FACE_KEYS, "headZoom"];

export function RetouchWaistGroup({ retouch, open, onToggle }: {
  retouch: RetouchController; open: boolean; onToggle: () => void;
}) {
  const { t, locale } = useI18n();
  const words = waistLabels(locale), sides = portraitLabels(locale);
  const title = portraitPanelLabels(locale).groups[9];
  const { recipe, setRecipe, applying, detection } = retouch;
  const ready = useMemo(() => waistContourAvailable(detection.result ?? null), [detection.result]);
  const headReady = useMemo(() => faceRowsReady(analyseFaces({ status: detection.status, result: detection.result }), recipe.face.selected),
    [detection.status, detection.result, recipe.face.selected]);
  const pose = detection.result?.poses?.[0];
  const off = (key: BodySliderKey) => applying || !bodySliderAvailable(pose, key);
  const left = recipe.body.waistContourLeft ?? 0, right = recipe.body.waistContourRight ?? 0;
  const linked = recipe.body.waistContourLinked !== false;
  const edit = (value: number, side: "left" | "right" | "both") => setRecipe(current => ({ ...current, body: {
    ...current.body, waistContourVersion: 1, ...(side !== "right" ? { waistContourLeft: value / 100 } : {}),
    ...(side !== "left" ? { waistContourRight: value / 100 } : {}),
  } }));
  const toggle = <button type="button" className="canvas-retouch__chip canvas-retouch__link" aria-pressed={linked}
    disabled={applying || !ready} aria-label={t("canvas.retouch.linkSides")} title={t("canvas.retouch.linkSides")}
    onClick={() => setRecipe(current => ({ ...current, body: { ...current.body,
      waistContourLinked: !linked, ...(!linked ? { waistContourRight: current.body.waistContourLeft ?? 0 } : {}),
    } }))}>⛓&#xFE0E;</button>;
  const legs = recipe.body.legs;
  const torso = recipe.body.torso;
  const neckLength = recipe.body.neckLength ?? 0;
  const waistLength = recipe.body.waistLength ?? 0;
  // shortcut: one head size per photo, move to per-face storage when two people need different values
  const headSize = (recipe.body.headSizeFace ?? recipe.face.selected) === recipe.face.selected ? recipe.body.headSize ?? 0 : 0;
  const height = recipe.body.height ?? 0;
  const local = BODY_LOCAL_KEYS.map(field => ({ field, min: BODY_BLOB_MIN[field], value: recipe.body[field] ?? 0 }));
  const shape = recipe.body.bodyWidth;
  const thigh = recipe.body.thigh;
  const shank = recipe.body.shank;
  const setBody = (patch: Partial<typeof recipe.body>) => setRecipe(current => ({
    ...current, body: { ...current.body, ...patch },
  }));
  const active = OWNED_FACE_KEYS.some(key => recipe.face.values[key] !== 0 || (recipe.face.right[key] ?? 0) !== 0) || left !== 0 || right !== 0 || legs !== 0 || torso !== 0 || neckLength !== 0 || waistLength !== 0 || (recipe.body.headSize ?? 0) !== 0 || height !== 0 || local.some(item => item.value !== 0) || shape !== 0 || thigh !== 0 || shank !== 0;
  return <RetouchSection title={title} open={open} onToggle={onToggle} active={active} disabled={applying}
    resetLabel={t("canvas.retouch.groupReset", { group: title })}
    onReset={() => setRecipe(current => ({ ...current, face: resetFaceKeys(current.face, OWNED_FACE_KEYS), body: { ...current.body,
      waistContourLeft: 0, waistContourRight: 0, waistContourLinked: true,
      legs: 0, torso: 0, neckLength: 0, waistLength: 0, headSize: 0, height: 0, bodyWidth: 0,
      shoulder: 0, trapezius: 0, neckWidth: 0, chest: 0, pelvis: 0, arm: 0, thigh: 0, shank: 0,
    } }))}>
    {!ready ? <p className="canvas-retouch__hint" role="status">{words.missing}</p> : null}
    <RetouchKeySlider label={t("canvas.retouch.fkHeadZoom")} value={headSize * 100} min={-100} max={100} disabled={applying || !headReady}
      onChange={value => setRecipe(current => ({ ...current, body: { ...current.body, headSize: value / 100, headSizeFace: current.face.selected } }))} />
    {BODY_FACE_KEYS.map(key => <RetouchFaceKeyRow key={key} retouch={retouch} name={key} ready={headReady} />)}
    <RetouchKeySlider label={linked ? words.width : words.width + " · " + sides.photoLeft} help={words.help}
      value={left * 100} min={-100} max={100} disabled={applying || !ready} extra={toggle}
      onChange={value => edit(value, linked ? "both" : "left")} />
    {!linked ? <RetouchKeySlider label={words.width + " · " + sides.photoRight} value={right * 100}
      min={-100} max={100} disabled={applying || !ready} onChange={value => edit(value, "right")} /> : null}
    <RetouchKeySlider label={words.torso} value={torso * 100} min={-100} max={100} disabled={off("torso")}
      onChange={value => setBody({ torso: value / 100 })} />
    <RetouchKeySlider label={words.neckLength} value={neckLength * 100} min={-100} max={100} disabled={off("neckLength")}
      onChange={value => setBody({ neckLength: value / 100 })} />
    <RetouchKeySlider label={words.waistLength} value={waistLength * 100} min={-100} max={100} disabled={off("waistLength")}
      onChange={value => setBody({ waistLength: value / 100 })} />
    <RetouchKeySlider label={words.height} value={height * 100} min={0} max={100} disabled={off("height")}
      onChange={value => setBody({ height: value / 100 })} />
    {local.map(({ field, min, value }) => <RetouchKeySlider key={field} label={words[field]} value={value * 100}
      min={min * 100} max={100} disabled={off(field)} onChange={next => setBody({ [field]: next / 100 })} />)}
    <RetouchKeySlider label={words.shape} value={shape * 100} min={-100} max={100} disabled={off("bodyWidth")}
      onChange={value => setBody({ bodyWidth: value / 100, bodyWidthVersion: 2 })} />
    <RetouchKeySlider label={t("canvas.retouch.bodyLegs")} value={legs * 100} min={0} max={100}
      disabled={off("legs")} onChange={value => setBody({ legs: value / 100 })} />
    <RetouchKeySlider label={words.legThickness + " · " + words.legMix[0]} value={-thigh * 100} min={-100} max={100}
      disabled={off("thigh")} onChange={value => setBody({ thigh: -value / 100 })} />
    <RetouchKeySlider label={words.legThickness + " · " + words.legMix[1]} value={-shank * 100} min={-100} max={100}
      disabled={off("shank")} onChange={value => setBody({ shank: -value / 100 })} />
    <p className="canvas-retouch__hint">{words.pending}</p>
  </RetouchSection>;
}
