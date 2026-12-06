import { useState, type FormEvent } from "react";
import { useI18n } from "../../../i18n";
import { MAX_PRESET_NAME, MAX_PRESETS, type RetouchPreset } from "../../../lib/retouch/presetStore";
import type { PresetController } from "./usePhotoPresets";

function PresetRow({ preset, controller, disabled }: { preset: RetouchPreset; controller: PresetController; disabled: boolean }) {
  const { t } = useI18n();
  const [editing, setEditing] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (editing !== null) controller.rename(preset.id, editing);
    setEditing(null);
  };
  if (editing !== null) {
    return (
      <li className="retouch-preset">
        <form className="retouch-preset__edit" onSubmit={submit}
          onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); setEditing(null); } }}>
          <div className="canvas-retouch__field retouch-preset__name-input">
            <input type="text" value={editing} maxLength={MAX_PRESET_NAME} autoFocus
              aria-label={t("photoEdit.presetRenameTip", { name: preset.name })} onChange={(event) => setEditing(event.target.value)} />
          </div>
          <button type="submit" className="canvas-retouch__chip" disabled={editing.trim() === ""}>{t("photoEdit.presetRenameSave")}</button>
          <button type="button" className="canvas-retouch__chip" onClick={() => setEditing(null)}>{t("photoEdit.presetCancel")}</button>
        </form>
      </li>
    );
  }
  return (
    <li className="retouch-preset">
      <span className="retouch-preset__name" title={preset.name}>{preset.name}</span>
      <button type="button" className="canvas-retouch__chip" disabled={disabled}
        title={t("photoEdit.presetApplyTip", { name: preset.name })} aria-label={t("photoEdit.presetApplyTip", { name: preset.name })}
        onClick={() => controller.apply(preset.id)}>{t("photoEdit.presetApply")}</button>
      <button type="button" className="canvas-retouch__chip" title={t("photoEdit.presetRenameTip", { name: preset.name })}
        aria-label={t("photoEdit.presetRenameTip", { name: preset.name })} onClick={() => setEditing(preset.name)}>{t("photoEdit.presetRename")}</button>
      <button type="button" className="canvas-retouch__chip" aria-label={confirming ? t("photoEdit.presetDeleteConfirmAria", { name: preset.name }) : t("photoEdit.presetDeleteTip", { name: preset.name })}
        title={t("photoEdit.presetDeleteTip", { name: preset.name })} onBlur={() => setConfirming(false)}
        onClick={() => (confirming ? controller.remove(preset.id) : setConfirming(true))}>
        {confirming ? t("photoEdit.presetDeleteConfirm") : t("photoEdit.presetDelete")}
      </button>
    </li>
  );
}

/** Saved adjustment presets: save the current slider values, apply, rename, delete, and undo the last apply. */
export function RetouchPresetsPanel({ controller, applying }: { controller: PresetController; applying: boolean }) {
  const { t } = useI18n();
  const [name, setName] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (controller.save(name)) setName("");
  };
  return (
    <div className="canvas-retouch__section">
      <p className="canvas-retouch__hint">{t("photoEdit.presetSaveHint")}</p>
      <form className="retouch-preset__save" onSubmit={submit}>
        <div className="canvas-retouch__field retouch-preset__name-input">
          <input type="text" value={name} maxLength={MAX_PRESET_NAME} placeholder={t("photoEdit.presetNamePlaceholder")}
            aria-label={t("photoEdit.presetNameLabel")} title={t("photoEdit.presetNameLabel")} disabled={applying}
            onChange={(event) => setName(event.target.value)} />
        </div>
        <button type="submit" className="canvas-retouch__chip" disabled={applying || !controller.canSave || controller.atLimit || name.trim() === ""}>{t("photoEdit.presetSave")}</button>
      </form>
      {controller.atLimit ? <p className="canvas-retouch__hint" role="status">{t("photoEdit.presetLimit", { max: MAX_PRESETS })}</p> : null}
      {controller.notice === "save-failed" ? <p className="canvas-retouch__hint" role="alert">{t("photoEdit.presetSaveFailed")}</p> : null}
      <button type="button" className="canvas-retouch__chip" disabled={!controller.canUndo || applying}
        title={t("photoEdit.presetUndoTip")} onClick={controller.undo}>{t("photoEdit.presetUndo")}</button>
      {controller.presets.length === 0 ? <p className="canvas-retouch__hint">{t("photoEdit.presetEmpty")}</p> : (
        <ul className="retouch-preset__list" aria-label={t("photoEdit.presetListAria")}>
          {controller.presets.map((preset) => <PresetRow key={preset.id} preset={preset} controller={controller} disabled={applying} />)}
        </ul>
      )}
    </div>
  );
}
