import { useEffect, useState } from "react";
import { useI18n } from "../../i18n";
import { useMpwStore } from "../../store/mpwStore";
import { Select } from "../controls/Select";
import { MPW_ENGINES_SHOWN } from "../../lib/mpwEngines";
import { UserCliStatus } from "./UserCliStatus";
import { MpwUpdateRows } from "./MpwUpdateRows";
import { Button, InfoTip } from "../ui";

export function MpwSettings() {
  const { t } = useI18n();
  const { engine, models, modelOptions, connected, phase, error, configure } = useMpwStore();
  const [model, setModel] = useState(models[engine]);
  // The notice belongs to the engine/model pair that was saved. Saving moves the store's model to the saved one, so an effect that
  // cleared the notice on that move would erase it in the same commit that shows it; keying it to the pair clears it only when the pair differs.
  const [savedKey, setSavedKey] = useState<string | null>(null);
  const selectedModel = models[engine];
  const saved = savedKey === `${engine}\n${model}`;
  useEffect(() => { setModel(selectedModel); }, [engine, selectedModel]);
  const blocked = phase === "preparing";
  const canSave = !blocked && connected[engine] && modelOptions[engine].includes(model);
  return (
    <>
    <article className="settings-row">
      <div className="settings-row__copy">
        <h4>{t("mpw.title")} <InfoTip label={t("mpw.title")}>{t("mpw.settings.flow")} {t("mpw.settings.flowNote")} {t("mpw.accountNote")}</InfoTip></h4>
        {error && <p role="alert">{error}</p>}
      </div>
    </article>
    <article className="settings-row">
      <div className="settings-row__copy">
        <h4>{t("mpw.settings.modelTitle")} <InfoTip label={t("mpw.settings.modelTitle")}><p>{t("mpw.settings.modelBody")}</p><p>{t("mpw.settings.modelNote")}</p></InfoTip></h4>
        <p role="status">{connected[engine] ? t("mpw.settings.statusOk") : t("mpw.settings.statusNeed")}</p>
      </div>
      <div className="settings-row__control" style={{ display: "grid", gap: "var(--sp-2)", minWidth: 0 }}>
        <label htmlFor="mpw-account-engine">{t("mpw.settings.accountLabel")}</label>
        <Select id="mpw-account-engine" ariaLabel={t("mpw.settings.accountLabel")} value={engine} disabled={blocked}
          items={MPW_ENGINES_SHOWN.map(value => ({ value, label: connected[value] ? t(`mpw.accountLabel.${value}`)
            : `${t(`mpw.accountLabel.${value}`)} · ${t("mpw.settings.engineNeedsConnect")}`, disabled: !connected[value] }))}
          onChange={value => { if (configure({ engine: value })) setSavedKey(null); }} />
        {MPW_ENGINES_SHOWN.some(value => !connected[value]) ? <p className="settings-row__microcopy">{t("mpw.settings.engineDisabledHint")}</p> : null}
        <label htmlFor="mpw-reasoning-model">{t("mpw.settings.modelLabel")}</label>
        <Select id="mpw-reasoning-model" ariaLabel={t("mpw.settings.modelLabel")} value={model}
          disabled={blocked || !connected[engine]} items={modelOptions[engine].map(value => ({ value, label: value }))}
          placeholder={model ? `${model} · ${t("mpw.unavailable")}` : t("mpw.modelPlaceholder")}
          onChange={value => { setModel(value); setSavedKey(null); }} />
        <Button variant="secondary" size="md" className="settings-btn" data-ui-inline disabled={!canSave}
          onClick={() => { if (canSave && configure({ models: { ...models, [engine]: model } })) setSavedKey(`${engine}\n${model}`); }}>{t("mpw.save")}</Button>
        {saved && <p role="status">{t("mpw.settings.saved")}</p>}
      </div>
    </article>
    {engine === "claude" ? <UserCliStatus only={["claude"]} /> : null}
    <MpwUpdateRows />
    </>
  );
}
