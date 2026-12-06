import { useEffect, useState } from "react";
import { useAppStore } from "../store/useAppStore";
import { useMpwStore } from "../store/mpwStore";
import { IMAGE_MODEL_OPTIONS } from "../lib/imageModels";
import { modelRowsForBuild } from "../lib/modelRowChips";
import { IS_DEV_UI } from "../lib/devMode";
import { MPW_ENGINES_SHOWN } from "../lib/mpwEngines";
import { mpwModelLabels, mpwRecommendation } from "../lib/mpwRecommendation";
import { useI18n } from "../i18n";
import { Button, ConfirmDialog, Field, Modal, Select, StatusNote, Switch } from "./ui";
import "../styles/ui-dialogs.css";
import "../styles/work-settings-popup.css";

type Props = { first: boolean; onClose: () => void; onBack: () => void; onSaved: () => void };
function useMpwSelection(t: (key: string) => string) {
  const [selection, setSelection] = useState<string | null>(null);
  const currentEngine = useMpwStore(s => s.engine);
  const currentModel = useMpwStore(s => s.models[s.engine]);
  const connected = useMpwStore(s => s.connected);
  const modelOptions = useMpwStore(s => s.modelOptions);
  const choices = MPW_ENGINES_SHOWN.filter(engine => connected[engine]).flatMap(engine => modelOptions[engine].map(model => ({ engine, model, value: `${engine}:${model}` })));
  const selectedValue = selection ?? `${currentEngine}:${currentModel}`;
  const chosen = choices.find(choice => choice.value === selectedValue);
  const engine = chosen?.engine ?? currentEngine, model = chosen?.model ?? currentModel;
  const modelLabels = mpwModelLabels(t), recommended = mpwRecommendation(connected);
  const engineLabels = { codex: t("mpw.engineNames.gpt"), claude: t("mpw.accountLabel.claude"), grok: t("mpw.accountLabel.grok") };
  const groups = MPW_ENGINES_SHOWN.map(engine => ({ label: engineLabels[engine], items: choices.filter(choice => choice.engine === engine).map(choice => ({
    value: choice.value, label: modelLabels[choice.model] ?? choice.model,
    sub: recommended?.engine === engine && recommended.model === choice.model ? t("mpw.recommended") : undefined,
  })) }));
  return { selectedValue, setSelection, chosen, engine, model, groups, available: choices.length > 0,
    dirty: selection !== null && selectedValue !== `${currentEngine}:${currentModel}` };
}
/** Every lane's image rows, as the model picker lists them; a row carries its lane so saving switches to it. */
function useImageModelDraft() {
  const provider = useAppStore(s => s.provider), stored = useAppStore(s => s.imageModel), capabilities = useAppStore(s => s.modelCapabilities);
  const current = IMAGE_MODEL_OPTIONS.find(o => o.value === stored && (!o.providerHint || o.providerHint === provider))
    ?? IMAGE_MODEL_OPTIONS.find(o => o.value === stored);
  const rows = modelRowsForBuild(IMAGE_MODEL_OPTIONS.filter(o => !o.hidden || o === current), { devUi: IS_DEV_UI, capabilities, selected: current });
  const key = (o: (typeof rows)[number]) => o.providerHint ? `${o.providerHint}:${o.value}` : o.value;
  const [draft, setDraft] = useState(current ? key(current) : stored);
  const [initialDraft] = useState(draft);
  const apply = () => {
    const row = rows.find(o => key(o) === draft);
    if (!row || row === current) return;
    if (row.providerHint) useAppStore.getState().setProvider(row.providerHint);
    useAppStore.getState().setImageModel(row.value);
  };
  return { draft, setDraft, apply, dirty: draft !== initialDraft, items: rows.map(o => ({ value: key(o), label: o.shortLabel })) };
}
/** Keep the draft owner mounted until dismissal is intentional. */
function useDraftDismiss(dirty: boolean, onClose: () => void, onBack: () => void) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const back = (event: PopStateEvent) => {
      if (window.location.hash === "#work-settings") return;
      if (!dirty) { onBack(); return; }
      event.stopImmediatePropagation();
      // Restore the popped dialog entry before the router runs; the paired hashchange reads this restored hash.
      window.history.pushState(null, "", "#work-settings");
      setOpen(true);
    };
    window.addEventListener("popstate", back, true);
    return () => window.removeEventListener("popstate", back, true);
  }, [dirty, onBack]);
  // An approved discard uses the parent's explicit close path, which restores its original return hash.
  return { open, close: () => dirty ? setOpen(true) : onClose(), cancel: () => setOpen(false), discard: onClose };
}
/** Drafts only existing app defaults. Cancel never mutates generation or MPW preferences. */
export function WorkSettingsPopup({ first, onClose, onBack, onSaved }: Props) {
  const { t } = useI18n();
  const image = useImageModelDraft();
  const [initialMpw] = useState(() => useMpwStore.getState());
  const [enabled, setEnabled] = useState(initialMpw.enabled);
  const { selectedValue, setSelection, chosen, engine, model, groups, available, dirty: mpwDirty } = useMpwSelection(t);
  const refresh = useMpwStore(s => s.refresh);
  useEffect(() => { void refresh(); }, [refresh]);
  const preparing = useMpwStore(s => s.phase === "preparing");
  const [failed, setFailed] = useState(false);
  const dismiss = useDraftDismiss(image.dirty || mpwDirty || enabled !== initialMpw.enabled, onClose, onBack);
  const save = () => {
    if (preparing) return;
    if (enabled && !chosen) { setFailed(true); return; }
    try {
      if (!initialMpw.configure({ enabled, engine, models: { ...useMpwStore.getState().models, [engine]: model.trim() } })) { setFailed(true); return; }
      image.apply();
      onSaved();
    } catch { setFailed(true); }
  };
  return <><Modal open labelledBy="work-settings-title" size="md" purpose="form" onClose={dismiss.close}>
    <div className="ui-dialog work-settings-popup">
      <h2 id="work-settings-title" className="ui-dialog__title">{t("workSettings.title")}</h2>
      <div className="ui-dialog__body">
        <p className="work-settings-popup__hint">{t(first ? "workSettings.firstHint" : "workSettings.hint")}</p>
        <Field label={t("settings.imageModel.title")} inputID="work-settings-image-model" isDisabled={preparing || image.items.length === 0}>
          <Select id="work-settings-image-model" value={image.draft} onChange={image.setDraft}
            disabled={preparing || image.items.length === 0} items={image.items} />
        </Field>
        <Switch checked={enabled} label={t("mpw.toggle")} disabled={preparing || (!enabled && !chosen)} onChange={setEnabled} />
        <Field label={t("mpw.model")} inputID="work-settings-mpw-model" isDisabled={preparing || !available}>
          <Select id="work-settings-mpw-model" value={selectedValue} disabled={preparing || !available} groups={groups} onChange={setSelection} />
        </Field>
        {!available && <StatusNote tone="info" live="polite">{t("workSettings.connectMpw")}</StatusNote>}
        {failed && <StatusNote tone="error">{t("workSettings.saveFailed")}</StatusNote>}
      </div>
      <div className="ui-dialog__actions">
        <Button onClick={onClose}>{t("workSettings.cancel")}</Button>
        {first && <Button onClick={onSaved}>{t("workSettings.skip")}</Button>}
        <Button variant="primary" disabled={preparing} onClick={save}>{t(first ? "workSettings.saveStart" : "mpw.save")}</Button>
      </div>
    </div>
  </Modal>
    <ConfirmDialog open={dismiss.open} title={t("workSettings.discardTitle")} body={t("workSettings.discardBody")}
      confirmLabel={t("workSettings.discard")} cancelLabel={t("workSettings.keepEditing")} destructive
      onCancel={dismiss.cancel} onConfirm={dismiss.discard} />
  </>;
}
