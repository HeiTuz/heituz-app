import { useI18n } from "../../../i18n";
import { InfoTip } from "../../controls/InfoTip";
import { undoMaskStroke, type LocalMaskKind } from "../../../lib/retouch/localMask";
import { createLocalAdjustment, LOCAL_EFFECT_KEYS, type LocalAdjustment, type LocalEffects } from "../../../lib/retouch/localRecipe";
import { buildSemanticSnapshot, semanticHasData, snapshotPersonSemanticData, type SemanticSource, type SemanticTarget } from "../../../lib/retouch/semanticMask";
import { localLabels } from "../../../i18n/retouchLocal";
import { RetouchSlider } from "./RetouchSlider";
import { LocalSelectiveControls } from "./LocalSelectiveControls";
import { LocalHslControls } from "./LocalHslControls";
import { LocalGradingControls } from "./LocalGradingControls";
import { LocalLevelsControls } from "./LocalLevelsControls";
import { LocalCurvesControls } from "./LocalCurvesControls";
import { selectedLocal, updateLocal, type RetouchLocalState } from "./useLocalMaskPointer";
import { maskPanelLabels } from "../../../i18n/retouchMaskPanel";

const KINDS: readonly LocalMaskKind[] = ["brush", "linear", "radial"];

function newLocalId(existing: readonly LocalAdjustment[]): string {
  let id: string;
  do id = `local-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  while (existing.some((local) => local.id === id));
  return id;
}

function individualDetectionNotice(semantic: SemanticSource | undefined, t: (key: string) => string): string | null {
  switch (semantic?.status ?? "idle") {
    case "idle": return t("canvas.retouch.individualIdle");
    case "loading": return t("canvas.retouch.individualLoading");
    case "unsupported": return t("canvas.retouch.individualUnsupported");
    case "failed": return t("canvas.retouch.individualFailed");
    case "ready": return semantic?.result?.faces?.length ? null : t("canvas.retouch.individualEmpty");
  }
}

export function RetouchLocalTab({ retouch, erase, setErase }: { retouch: RetouchLocalState & { semantic?: SemanticSource }; erase: boolean; setErase: (value: boolean) => void }) {
  const { locale, t } = useI18n();
  const labels = localLabels(locale);
  const panel = maskPanelLabels(locale);
  const [category, setCategory] = useState<"person" | "background" | "custom" | "individual">("person");
  const { recipe, setRecipe, applying } = retouch;
  const locals = recipe.locals;
  const selected = selectedLocal(retouch);
  const patch = (change: (local: LocalAdjustment) => LocalAdjustment) => {
    if (selected) setRecipe((current) => updateLocal(current, selected.id, change));
  };
  const add = (kind: LocalMaskKind) => {
    const created = createLocalAdjustment(kind, newLocalId(locals));
    setRecipe((current) => ({ ...current, locals: [...current.locals, created] }));
    retouch.setLocalId(created.id);
  };
  const addSemantic = (target: SemanticTarget) => {
    const snapshot = buildSemanticSnapshot(retouch.semantic?.result ?? null);
    const created = createLocalAdjustment("semantic", newLocalId(locals),
      snapshot ? { target, data: snapshot.data, presence: snapshot.presence } : { target });
    setRecipe((current) => ({ ...current, locals: [...current.locals, created] }));
    retouch.setLocalId(created.id);
  };
  const remove = (index: number) => {
    const removed = locals[index];
    const next = locals[index + 1] ?? locals[index - 1] ?? null;
    setRecipe((current) => ({ ...current, locals: current.locals.filter((local) => local.id !== removed.id) }));
    if (removed.id === retouch.localId) retouch.setLocalId(next?.id ?? null);
  };
  const move = (index: number, offset: -1 | 1) => setRecipe((current) => {
    const target = index + offset;
    if (target < 0 || target >= current.locals.length) return current;
    const next = [...current.locals];
    [next[index], next[target]] = [next[target], next[index]];
    return { ...current, locals: next };
  });
  const setEffect = (key: keyof LocalEffects, value: number) => patch((local) => ({ ...local, effects: { ...local.effects, [key]: value } }));
  const mask = selected?.mask;
  const individualNotice = category === "individual" ? individualDetectionNotice(retouch.semantic, t) : null;
  const ordinal = (local: LocalAdjustment, index: number) => locals.slice(0, index + 1).filter((other) => other.mask.type === local.mask.type
    && (other.mask.type !== "semantic" || other.mask.target === (local.mask.type === "semantic" ? local.mask.target : null))).length;
  const maskLabel = (local: LocalAdjustment) => local.mask.type === "semantic"
    ? local.mask.target.startsWith("person-") ? panel.person(Number(local.mask.target.slice(7)) + 1) : labels.semantic[local.mask.target]
    : labels.kind[local.mask.type];
  const semanticStatus = (local: LocalAdjustment) => {
    if (local.mask.type !== "semantic") return null;
    if (semanticHasData(local.mask.data)) {
      if (local.mask.presence === "none") {
        if (local.mask.target === "person") return local.mask.invert ? labels.semanticNoneFull : labels.semanticNoPerson;
        return local.mask.invert ? labels.semanticNoneEmpty : labels.semanticBackgroundAll;
      }
      if (local.mask.presence === "uncertain") return labels.semanticUncertain;
      return labels.semanticScope[local.mask.target as "person" | "background"];
    }
    const status = retouch.semantic?.status ?? "idle";
    if (status === "loading") return labels.semanticLoading;
    if (status === "unsupported" || status === "failed") return labels.semanticFailed;
    return labels.semanticMissing;
  };

  return (
    <div className="canvas-retouch__section">
      <InfoTip label={labels.tab}>{labels.hint}</InfoTip>
      <div className="canvas-retouch__channels" role="group" aria-label={panel.category}>
        {(["person", "background", "individual", "custom"] as const).map((target) => <button type="button" key={target}
          className={"canvas-retouch__chip" + (category === target ? " canvas-retouch__chip--active" : "")}
          aria-pressed={category === target} disabled={applying} onClick={() => setCategory(target)}>
          {target === "person" ? panel.people : target === "background" ? panel.background : target === "custom" ? panel.custom : panel.individual}
        </button>)}
      </div>
      <p className="canvas-retouch__hint">{panel.pets}</p>
      <h3 className="canvas-retouch__heading">{panel.create}</h3>
      {individualNotice ? <p className="canvas-retouch__hint" role="status">{individualNotice}</p> : null}
      <div className="canvas-retouch__channels" role="group" aria-label={labels.add}>
        {category === "custom" ? KINDS.map((kind) => (
          <button key={kind} type="button" className="canvas-retouch__chip" disabled={applying} onClick={() => add(kind)}>{labels.addKind[kind]}</button>
        )) : category === "individual" ? (retouch.semantic?.result?.faces ?? []).map((_face, index) => (
          <button key={index} type="button" className="canvas-retouch__chip" disabled={applying}
            onClick={() => {
              const data = snapshotPersonSemanticData(retouch.semantic!.result!, index);
              const created = createLocalAdjustment("semantic", newLocalId(locals), { target: `person-${index}`, data, presence: "person" });
              setRecipe((current) => ({ ...current, locals: [...current.locals, created] }));
              retouch.setLocalId(created.id);
            }}>{panel.person(index + 1)}</button>
        )) : <button type="button" className="canvas-retouch__chip" disabled={applying}
          onClick={() => addSemantic(category as "person" | "background")}>{labels.addSemantic[category as "person" | "background"]}</button>}
      </div>
      {locals.length === 0 ? <p className="canvas-retouch__hint">{labels.empty}</p> : (
        <ul className="canvas-retouch__locals" aria-label={labels.list}>
          {locals.map((local, index) => (
            <li key={local.id} className="canvas-retouch__channels">
              <button type="button"
                className={`canvas-retouch__chip${local.id === retouch.localId ? " canvas-retouch__chip--active" : ""}`}
                aria-pressed={local.id === retouch.localId} title={labels.select}
                onClick={() => retouch.setLocalId(local.id)}
              >{maskLabel(local)} {ordinal(local, index)}</button>
              <button type="button" className="canvas-retouch__chip" aria-label={labels.moveUp} title={labels.moveUp}
                disabled={applying || index === 0} onClick={() => move(index, -1)}>↑</button>
              <button type="button" className="canvas-retouch__chip" aria-label={labels.moveDown} title={labels.moveDown}
                disabled={applying || index === locals.length - 1} onClick={() => move(index, 1)}>↓</button>
              <button type="button" className="canvas-retouch__chip" aria-label={labels.remove} title={labels.remove}
                disabled={applying} onClick={() => remove(index)}>✕</button>
            </li>
          ))}
        </ul>
      )}
      {selected && mask ? (
        <>
          <h3 className="canvas-retouch__heading">{panel.selected} · {maskLabel(selected)}</h3>
          {mask.type === "semantic" ? <p className="canvas-retouch__hint">{semanticStatus(selected)}</p> : null}
          <RetouchSlider label={labels.strength} min={0} max={100} step={1} neutral={100} value={selected.strength}
            disabled={applying} onChange={(value) => patch((local) => ({ ...local, strength: value }))} />
          <RetouchSlider label={labels.feather} min={0} max={100} step={1} value={mask.feather}
            disabled={applying} onChange={(value) => patch((local) => ({ ...local, mask: { ...local.mask, feather: value } }))} />
          <button type="button" className={`canvas-retouch__chip${mask.invert ? " canvas-retouch__chip--active" : ""}`}
            aria-pressed={mask.invert} disabled={applying}
            onClick={() => patch((local) => ({ ...local, mask: { ...local.mask, invert: !local.mask.invert } }))}>{labels.invert}</button>
          {mask.type === "brush" ? (
            <>
              <p className="canvas-retouch__hint">{labels.brushHint}</p>
              <div className="canvas-retouch__channels" role="group" aria-label={labels.brushHint}>
                {(["paint", "erase"] as const).map((mode) => <button key={mode} type="button"
                  className={`canvas-retouch__chip${erase === (mode === "erase") ? " canvas-retouch__chip--active" : ""}`}
                  aria-pressed={erase === (mode === "erase")} disabled={applying}
                  onClick={() => setErase(mode === "erase")}>{mode === "paint" ? labels.paint : labels.erase}</button>)}
              </div>
              <p className="canvas-retouch__hint">{labels.eraseHint}</p>
              <RetouchSlider label={labels.size} min={1} max={60} step={1} neutral={8} value={retouch.maskSize}
                disabled={applying} onChange={retouch.setMaskSize} />
              <RetouchSlider label={labels.hardness} min={0} max={100} step={1} neutral={50} value={retouch.maskHardness}
                disabled={applying} onChange={retouch.setMaskHardness} />
              <RetouchSlider label={labels.opacity} min={1} max={100} step={1} neutral={100} value={retouch.maskOpacity}
                disabled={applying} onChange={retouch.setMaskOpacity} />
              <button type="button" className="canvas-retouch__chip" disabled={applying || mask.strokes.length === 0}
                onClick={() => patch((local) => ({ ...local, mask: undoMaskStroke(local.mask) }))}>{labels.undo}</button>
            </>
          ) : null}
          <details className="canvas-retouch__group" open>
          <summary className="canvas-retouch__group-toggle">{panel.basic}</summary>
          {LOCAL_EFFECT_KEYS.map((key) => (
            <RetouchSlider key={key} label={labels.effect[key]} value={selected.effects[key]} disabled={applying}
              min={key === "exposure" ? -4 : -100} max={key === "exposure" ? 4 : 100} step={key === "exposure" ? 0.05 : 1}
              digits={key === "exposure" ? 2 : 0} onChange={(value) => setEffect(key, value)} />
          ))}
          </details>
          {panel.groups.map((name, index) => <details key={name} className="canvas-retouch__group">
            <summary className="canvas-retouch__group-toggle">{name}</summary>
            {index === 0 ? <LocalLevelsControls retouch={retouch} /> : index === 1 ? <LocalCurvesControls retouch={retouch} /> : index === 2 ? <LocalHslControls retouch={retouch} /> : index === 3 ? <LocalGradingControls retouch={retouch} /> : <LocalSelectiveControls retouch={retouch} />}
          </details>)}
        </>
      ) : null}
    </div>
  );
}
import { useState } from "react";
