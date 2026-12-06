import type { ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { useAppStore } from "../../store/useAppStore";
import { selectResolvedNaiOptions } from "../../store/storeHelpers";
import { useI18n } from "../../i18n";
import { Select } from "../controls";
import { InfoTip } from "../ui";
import {
  NAI_CFG_RESCALE_RANGE,
  NAI_MAX_SEED,
  NAI_SCALE_RANGE,
  NAI_STEPS_RANGE,
  NAI_UI_NOISE_SCHEDULES,
  NAI_UI_QUALITY_PRESETS,
  NAI_UI_SAMPLERS,
  NAI_UI_UC_PRESETS,
  isNaiV5Model,
} from "../../lib/naiOptions";
import type { SizePreset } from "../../types";
import { NAI_IMAGE_MODEL_OPTIONS } from "../../lib/imageModels";

/** NovelAI prices per resolution tier, so these are presets rather than a
 *  free-form pair — storeHelpers already exempts nai from custom sizing.
 *  Keys are literals rather than a stored `labelKey`: the i18n contract test
 *  resolves t() statically and a variable key is unverifiable. */
const NAI_SIZES = [
  { value: "832x1216", label: "nai.size.portrait" },
  { value: "1216x832", label: "nai.size.landscape" },
  { value: "1024x1024", label: "nai.size.square" },
] as const;

/** A field row with its explanation behind an (i) beside it. The button stays outside the <label>, so it does not become part of the field's name. */
function HelpRow({ label, help, children }: { label: string; help: string; children: ReactNode }) {
  return <div className="nai-controls__help-row">{children}<InfoTip label={label}>{help}</InfoTip></div>;
}

/** A checkbox row with its explanation behind an (i). */
function NaiToggleRow({ label, help, checked, onChange }: { label: string; help: string; checked: boolean; onChange: (next: boolean) => void }) {
  return <HelpRow label={label} help={help}>
    <label className="nai-controls__row nai-controls__row--toggle">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  </HelpRow>;
}

export function NaiControlsPanel() {
  const { t } = useI18n();
  // Reads RESOLVED (fallback -> operator config -> user override), writes
  // OVERRIDES. useShallow is required: this selector builds a new object per
  // call and Zustand 5 passes selector output straight to useSyncExternalStore.
  const options = useAppStore(useShallow(selectResolvedNaiOptions));
  const setNaiOption = useAppStore((s) => s.setNaiOption);
  const resetNaiOptions = useAppStore((s) => s.resetNaiOptions);
  const imageModel = useAppStore((s) => s.imageModel);
  const setImageModel = useAppStore((s) => s.setImageModel);
  const sizePreset = useAppStore((s) => s.sizePreset);
  const setSizePreset = useAppStore((s) => s.setSizePreset);
  const isV5 = isNaiV5Model(imageModel);

  const seedText = options.seed === null ? "" : String(options.seed);

  return (
    <>
      <div className="option-group nai-controls">
        <div className="section-title">{t("nai.panel.modelTitle")}</div>
        <Select
          items={NAI_IMAGE_MODEL_OPTIONS.map((option) => ({
            value: option.value,
            label: option.shortLabel,
          }))}
          value={imageModel}
          onChange={(value) => {
            // Reset the V5-only options when leaving V5 so a hidden control's
            // value is not silently in effect. The payload and adapter guard
            // this too; this is the coherence half (005 R2-B2).
            if (!isNaiV5Model(value)) {
              setNaiOption("straightAlpha", false);
              setNaiOption("qualityPresetId", "standard");
            }
            setImageModel(value as typeof imageModel);
          }}
          ariaLabel={t("nai.panel.modelTitle")}
        />
      </div>

      <div className="option-group nai-controls">
        <div className="section-title">{t("nai.panel.sizeTitle")}</div>
        <Select items={NAI_SIZES.map(size => ({ value: size.value, label: t(size.label), sub: size.value.replace("x", "×") }))}
          value={sizePreset} ariaLabel={t("nai.panel.sizeTitle")} onChange={next => setSizePreset(next as SizePreset)} />
      </div>

      <div className="option-group nai-controls">
        <div className="section-title">{t("nai.panel.samplingTitle")}</div>

        <label className="nai-controls__row">
          <span>{t("nai.field.sampler")}</span>
          <Select
            items={NAI_UI_SAMPLERS.map((value) => ({ value, label: value }))}
            value={options.sampler}
            onChange={(value) => setNaiOption("sampler", value)}
            ariaLabel={t("nai.field.sampler")}
          />
        </label>

        <label className="nai-controls__row">
          <span>{t("nai.field.noiseSchedule")}</span>
          <Select
            items={NAI_UI_NOISE_SCHEDULES.map((value) => ({ value, label: value }))}
            value={options.noiseSchedule}
            onChange={(value) => setNaiOption("noiseSchedule", value)}
            ariaLabel={t("nai.field.noiseSchedule")}
          />
        </label>

        <NaiToggleRow label={t("nai.field.autoSmea")} help={t("nai.help.autoSmea")} checked={options.autoSmea}
          onChange={(next) => setNaiOption("autoSmea", next)} />

        <label className="nai-controls__row nai-controls__row--slider">
          <span>{t("nai.field.steps")}</span>
          <Select items={Array.from({ length: Math.round((NAI_STEPS_RANGE.max - NAI_STEPS_RANGE.min) / 1) + 1 }, (_, index) => {
            const value = String(Number((NAI_STEPS_RANGE.min + index * 1).toFixed(2))); return { value, label: value };
          })} value={String(options.steps)} ariaLabel={t("nai.field.steps")}
            onChange={next => setNaiOption("steps", Number(next))} />
          <output>{options.steps}</output>
        </label>

        <label className="nai-controls__row nai-controls__row--slider">
          <span>{t("nai.field.scale")}</span>
          <Select items={Array.from({ length: Math.round((NAI_SCALE_RANGE.max - NAI_SCALE_RANGE.min) / 0.1) + 1 }, (_, index) => {
            const value = String(Number((NAI_SCALE_RANGE.min + index * 0.1).toFixed(2))); return { value, label: value };
          })} value={String(options.scale)} ariaLabel={t("nai.field.scale")}
            onChange={next => setNaiOption("scale", Number(next))} />
          <output>{options.scale.toFixed(1)}</output>
        </label>

        <HelpRow label={t("nai.field.cfgRescale")} help={t("nai.help.cfgRescale")}>
          <label className="nai-controls__row nai-controls__row--slider">
            <span>{t("nai.field.cfgRescale")}</span>
            <Select items={Array.from({ length: Math.round((NAI_CFG_RESCALE_RANGE.max - NAI_CFG_RESCALE_RANGE.min) / 0.01) + 1 }, (_, index) => {
              const value = String(Number((NAI_CFG_RESCALE_RANGE.min + index * 0.01).toFixed(2))); return { value, label: value };
            })} value={String(options.cfgRescale)} ariaLabel={t("nai.field.cfgRescale")}
              onChange={next => setNaiOption("cfgRescale", Number(next))} />
            <output>{options.cfgRescale.toFixed(2)}</output>
          </label>
        </HelpRow>

        <NaiToggleRow label={t("nai.field.decrisper")} help={t("nai.help.decrisper")} checked={options.decrisper}
          onChange={(next) => setNaiOption("decrisper", next)} />
      </div>

      <div className="option-group nai-controls">
        <div className="section-title">{t("nai.panel.presetTitle")}</div>

        <label className="nai-controls__row">
          <span>{t("nai.field.ucPreset")}</span>
          <Select
            items={NAI_UI_UC_PRESETS.map((value) => ({ value, label: t(`nai.ucPreset.${value}`) }))}
            value={options.ucPresetId}
            onChange={(value) => setNaiOption("ucPresetId", value)}
            ariaLabel={t("nai.field.ucPreset")}
          />
        </label>

        {/* V5-only. The payload strips it for V4.5 and the adapter pins it, so
            this gate is for coherence rather than correctness. */}
        {isV5 ? (
          <label className="nai-controls__row">
            <span>{t("nai.field.qualityPreset")}</span>
            <Select
              items={NAI_UI_QUALITY_PRESETS.map((value) => ({ value, label: t(`nai.qualityPreset.${value}`) }))}
              value={options.qualityPresetId}
              onChange={(value) => setNaiOption("qualityPresetId", value)}
              ariaLabel={t("nai.field.qualityPreset")}
            />
          </label>
        ) : null}
      </div>

      <div className="option-group nai-controls">
        <div className="section-title">{t("nai.panel.outputTitle")}</div>

        <NaiToggleRow label={t("nai.field.varietyPlus")} help={t("nai.help.varietyPlus")} checked={options.varietyPlus}
          onChange={(next) => setNaiOption("varietyPlus", next)} />

        {isV5 ? (
          <NaiToggleRow label={t("nai.field.straightAlpha")} help={t("nai.help.straightAlpha")} checked={options.straightAlpha}
            onChange={(next) => setNaiOption("straightAlpha", next)} />
        ) : null}

        <HelpRow label={t("nai.field.seed")} help={t("nai.help.seed")}>
          <label className="nai-controls__row">
            <span>{t("nai.field.seed")}</span>
            <input
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              className="custom-size-input"
              value={seedText}
              placeholder={t("nai.field.seedRandom")}
              onChange={(e) => {
                const digits = e.target.value.replace(/\D/g, "");
                // Empty maps to null, never 0: zero is a valid NovelAI seed and
                // would silently pin every generation to the same image.
                // Clamped here rather than dropped on reload — an out-of-range
                // value used to display for the session and then vanish.
                setNaiOption("seed", digits === "" ? null : Math.min(Number(digits), NAI_MAX_SEED));
              }}
            />
          </label>
        </HelpRow>
      </div>

      <div className="option-group nai-controls">
        <button type="button" className="option-btn" onClick={resetNaiOptions}>
          {t("nai.resetDefaults")}
        </button>
      </div>
    </>
  );
}
