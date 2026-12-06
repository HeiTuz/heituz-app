import { imageOptionSupport } from "../lib/imageOptionSupport";
import type { Provider } from "../types";
import { IMAGE_MODEL_OPTIONS, UNSUPPORTED_IMAGE_MODELS, VIDEO_MODEL_OPTIONS } from "../lib/imageModels";
import { REASONING_EFFORT_OPTIONS } from "../lib/reasoning";
import { useAppStore } from "../store/useAppStore";
import { useI18n } from "../i18n";
import { IS_DEV_UI } from "../lib/devMode";
import { modelRowsForBuild } from "../lib/modelRowChips";
import { subscriptionVideoShown } from "../lib/productPolicy";
import { Select } from "./controls/Select";

type ImageModelSelectProps = {
  variant: "settings" | "sidebar";
};

export function ImageModelSelect({ variant }: ImageModelSelectProps) {
  const { t } = useI18n();
  const imageModel = useAppStore((s) => s.imageModel);
  const provider = useAppStore((s) => s.provider);
  const setImageModel = useAppStore((s) => s.setImageModel);
  const setProvider = useAppStore((s) => s.setProvider);
  const videoModelSelected = useAppStore((s) => s.videoModelSelected);
  const selectVideoModel = useAppStore((s) => s.selectVideoModel);
  const reasoningEffort = useAppStore((s) => s.reasoningEffort);
  const setReasoningEffort = useAppStore((s) => s.setReasoningEffort);
  const id = variant === "settings" ? "settings-image-model" : "sidebar-image-model";
  const capabilities = useAppStore((s) => s.modelCapabilities);
  const current = IMAGE_MODEL_OPTIONS.find((option) => option.value === imageModel && (!option.providerHint || option.providerHint === provider))
    ?? IMAGE_MODEL_OPTIONS.find((option) => option.value === imageModel);
  // A product build lists no development lane's models (API-key lanes, agy, NovelAI, ComfyUI, KIE); the selected row stays.
  const modelOptions = modelRowsForBuild(IMAGE_MODEL_OPTIONS.filter((option) => !option.hidden || option === current), { devUi: IS_DEV_UI, capabilities, selected: current });
  // Settings lists every option across lanes, so a model value alone cannot say
  // which lane's row was picked (nano-banana-2 exists on agy and gemini-api).
  // The item value carries the hint so each row selects what its label advertises.
  const optionItemValue = (option: (typeof modelOptions)[number]) =>
    option.providerHint ? `${option.providerHint}:${option.value}` : option.value;

  // Lane tags reuse the names the settings provider sections already show.
  const laneLabelKeys: Partial<Record<Provider, string>> = {
    api: "settings.account.apiTitle",
    agy: "settings.account.agyTitle",
    "gemini-api": "provider.geminiApiCompatTitle",
    atlascloud: "settings.apiKeys.atlascloud.label",
    minimax: "settings.apiKeys.minimax.label",
    nai: "settings.account.naiTitle",
  };

  return (
    <div className={`image-model-select image-model-select--${variant}`}>
      <Select
        id={id}
        value={variant === "sidebar" && videoModelSelected ? `video:${videoModelSelected}` : current ? optionItemValue(current) : imageModel}
        onChange={(value) => {
          if (value.startsWith("video:")) { selectVideoModel(value.slice(6)); return; }
          const option = modelOptions.find((candidate) => optionItemValue(candidate) === value);
          if (!option) return;
          if (option.providerHint) setProvider(option.providerHint);
          setImageModel(option.value);
        }}
        items={[
          ...(variant === "sidebar" && subscriptionVideoShown(IS_DEV_UI)
            ? VIDEO_MODEL_OPTIONS.map(option => ({ value: `video:${option.value}`, label: t(option.fullLabelKey) })) : []),
          ...modelOptions.map((option) => {
            const laneKey = option.providerHint ? laneLabelKeys[option.providerHint] : undefined;
            return {
              value: optionItemValue(option),
              label: t(option.fullLabelKey),
              ...(laneKey ? { sub: t(laneKey) } : {}),
            };
          }),
          ...UNSUPPORTED_IMAGE_MODELS.map((option) => ({
            value: option.value,
            label: t(option.fullLabelKey),
            disabled: true,
          })),
        ]}
      />
      {variant === "sidebar" && !videoModelSelected && imageOptionSupport(provider, imageModel).has("reasoningEffort") ?
        <Select items={REASONING_EFFORT_OPTIONS.map(option => ({ value: option.value, label: t(option.fullLabelKey) }))}
          value={reasoningEffort} onChange={setReasoningEffort} ariaLabel={t("sidebar.reasoningLabel")} /> : null}
    </div>
  );
}
