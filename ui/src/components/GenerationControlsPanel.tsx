import { FalSizePicker } from './FalSizePicker';
import { KieSizePicker } from './KieSizePicker';
import { Select } from "./controls/Select";
import { API_IMAGE_TOOL_MODEL_OPTIONS } from "../lib/imageModels";
import type { ImageToolModel } from "../types";
import { useState } from "react";
import { useAppStore } from "../store/useAppStore";
import { useI18n } from "../i18n";
import { OptionGroup } from "./OptionGroup";
import { SizePicker } from "./SizePicker";
import { CountPicker } from "./CountPicker";
import { OptionSlotBox } from "./form/OptionChips";
import { CostLine } from "./form/CostLine";
import { OutputCompressionControl } from "./form/OutputCompressionControl";
import { PartialPreviewControl } from "./form/PartialPreviewControl";
import { ProviderStatusSelect } from "./settings/ProviderStatusSelect";
import { GrokSizePicker } from "./GrokSizePicker";
import { SizeRatioNote } from "./form/CapabilityFacts";
import { FormDetailExtras } from "./form/FormDetails";
import { GrokModelPicker } from "./GrokModelPicker";
import { VideoControlsPanel } from "./VideoControlsPanel";
import { NaiControlsPanel } from "./settings/NaiControlsPanel";
import { ComfyGenerationControls } from "./settings/ComfyGenerationControls";
import { IS_DEV_UI } from "../lib/devMode";
import { subscriptionVideoShown } from "../lib/productPolicy";
import { laneIsTemplateOnly } from "../lib/basicImageForm";
import { customerModelLabel } from "../lib/customerDisplay";
import { imageOptionSupport } from "../lib/imageOptionSupport";
import type { Format, GeminiImageModel, Moderation, Quality } from "../types";
import { GEMINI_RATIO_TO_SIZE } from "../../../shared/geminiImageSizes";
import { GEMINI_ASPECT_RATIOS, GEMINI_RESOLUTIONS, nearestGeminiParams, parseCurrentGeminiSettings } from "./form/geminiSizing";

const FORMAT_ITEMS = [
  { value: "png" as const, label: "PNG" },
  { value: "jpeg" as const, label: "JPEG" },
  { value: "webp" as const, label: "WebP" },
];

type PanelProps = {
  /** The create form picks the lane in its model card, so it does not repeat the lane list among the core lanes' controls. */
  providerStatus?: boolean;
  /**
   * The options most people never change go into one fold: format, moderation, the image tool model, and (from FormDetailExtras)
   * reasoning effort, web search and prompt handling. Off, the panel lists them where the other screens always did.
   */
  foldDetails?: boolean;
  /**
   * The panel is the node screen's "new node defaults". A node's image count lives in the node (`data.n`), and the count
   * and cost line here read the form's own count, which no node run uses, so both are left out rather than shown as if
   * they were the selected node's.
   */
  nodeDefaults?: boolean;
};

export function GenerationControlsPanel({ providerStatus = true, foldDetails = false, nodeDefaults = false }: PanelProps = {}) {
  const { t } = useI18n();
  const provider = useAppStore((s) => s.provider);
  const imageToolModel = useAppStore((s) => s.imageToolModel);
  const setImageToolModel = useAppStore((s) => s.setImageToolModel);
  const quality = useAppStore((s) => s.quality);
  const setQuality = useAppStore((s) => s.setQuality);
  const format = useAppStore((s) => s.format);
  const setFormat = useAppStore((s) => s.setFormat);
  const moderation = useAppStore((s) => s.moderation);
  const setModeration = useAppStore((s) => s.setModeration);
  const multimode = useAppStore((s) => s.multimode);
  const setMultimode = useAppStore((s) => s.setMultimode);
  const imageModel = useAppStore((s) => s.imageModel);
  const setImageModel = useAppStore((s) => s.setImageModel);
  const selectVideoModel = useAppStore((s) => s.selectVideoModel);
  const sizePreset = useAppStore((s) => s.sizePreset);
  const customW = useAppStore((s) => s.customW);
  const customH = useAppStore((s) => s.customH);
  const setSizePreset = useAppStore((s) => s.setSizePreset);
  const setCustomSize = useAppStore((s) => s.setCustomSize);
  const uiMode = useAppStore((s) => s.uiMode);
  const videoModelSelected = useAppStore((s) => s.videoModelSelected);
  const showMultimodeControls = uiMode === "classic";
  const isGrok = provider === "grok" || provider === "grok-api";
  const isAgyOnly = provider === "agy";
  const isGeminiApi = provider === "gemini-api";
  const isAnyGemini = isAgyOnly || isGeminiApi;
  const isNai = provider === "nai";
  const isComfy = provider === "comfy";
  // A lane only the template run can use makes one image per run and has no multimode.
  const templateOnly = laneIsTemplateOnly(provider);
  // NovelAI always returns PNG and reads none of the GPT-shaped controls, so
  // format and moderation would be inert switches.
  const support = imageOptionSupport(provider, imageModel, imageToolModel);
  const hideFormatControls = isGrok || isAnyGemini || isNai || !support.has("format");

  const currentSize = sizePreset === "custom" ? `${customW}x${customH}` : "1024x1024";
  const isGeminiAuto = isGeminiApi && sizePreset === "auto";
  const geminiMatched = isGeminiApi && !isGeminiAuto ? parseCurrentGeminiSettings(currentSize) : null;
  const geminiSettings = geminiMatched ?? { ratio: "", res: "" };
  const isGeminiCustomSize = isGeminiApi && !isGeminiAuto && sizePreset === "custom" && !geminiMatched;
  const geminiImageModel: GeminiImageModel = imageModel === "nano-banana-pro" ? "nano-banana-pro" : "nano-banana-2";

  const [geminiCustomOpen, setGeminiCustomOpen] = useState(false);
  const [geminiDraftW, setGeminiDraftW] = useState(String(customW));
  const [geminiDraftH, setGeminiDraftH] = useState(String(customH));

  const setGeminiSize = (ratio: string, res: string) => {
    const sizeStr = GEMINI_RATIO_TO_SIZE[ratio || "1:1"]?.[res || "1K"] || "1024x1024";
    const [w, h] = sizeStr.split("x").map(Number);
    setGeminiCustomOpen(false);
    setSizePreset("custom");
    setCustomSize(w, h);
  };

  const applyGeminiCustomSize = () => {
    const w = Number(geminiDraftW);
    const h = Number(geminiDraftH);
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return;
    setSizePreset("custom");
    setCustomSize(w, h);
    setGeminiCustomOpen(false);
  };

  const qualityItems = [
    { value: "low" as const, label: t("quality.lowLabel"), sub: t("quality.lowSub") },
    { value: "medium" as const, label: t("quality.mediumLabel"), sub: t("quality.mediumSub") },
    { value: "high" as const, label: t("quality.highLabel"), sub: t("quality.highSub") },
    ...(provider === "api" && imageToolModel ? [
      { value: "xhigh" as const, label: t("quality.xhighLabel") },
      { value: "max" as const, label: t("quality.maxLabel") },
    ] : []),
  ];
  const moderationItems = [
    { value: "auto" as const, label: t("moderation.autoLabel"), sub: t("moderation.autoSub") },
    {
      value: "low" as const,
      label: t("moderation.lowLabel"),
      sub: t("moderation.lowSub"),
      color: "var(--state-warning-text)",
    },
  ];
  const geminiModelItems = [
    { value: "nano-banana-2" as const, label: "Nano", sub: "Banana 2" },
    { value: "nano-banana-pro" as const, label: "Nano", sub: "Banana Pro" },
  ];
  const providerCompat = provider === "kie"
    ? { title: imageModel === "gpt-image-2-5-sunburst-text-to-image" ? "GPT Image 2.5 Sunburst" : "GPT Image 2", body: t("provider.kieCompatBody") }
    : provider === "fal"
    ? { title: customerModelLabel(imageModel), body: t("provider.falCompatBody") }
    : isGrok
    ? { title: t(IS_DEV_UI ? "provider.grokCompatTitle" : "provider.grokCompatTitleProduct"),
        body: t(IS_DEV_UI ? "provider.grokCompatBody" : "provider.grokCompatBodyProduct") }
    : isAgyOnly
      ? { title: t("provider.agyCompatTitle"), body: t("provider.agyCompatBody") }
      : isGeminiApi
        ? { title: t("provider.geminiApiCompatTitle"), body: t("provider.geminiApiCompatBody") }
        : isNai
          ? { title: t("nai.compatTitle"), body: t("nai.compatBody") }
          : { title: t("provider.gptCompatTitle"), body: t(IS_DEV_UI ? "provider.gptCompatBody" : "provider.gptCompatBodyProduct") };

  const imageToolControl = provider === "api" ? (
    <div className="option-group">
      <div className="section-title">{t("imageToolModel.title")}</div>
      <Select<ImageToolModel | "">
        ariaLabel={t("imageToolModel.title")}
        items={[{ value: "", label: t("imageToolModel.default") }, ...API_IMAGE_TOOL_MODEL_OPTIONS]}
        value={imageToolModel ?? ""}
        onChange={(value) => setImageToolModel(value || null)}
        portal
      />
    </div>
  ) : null;

  const formatControls = hideFormatControls ? null : (
    <>
      <OptionGroup<Format>
        title={t("format.title")}
        items={FORMAT_ITEMS}
        value={format}
        onChange={setFormat}
      /><OutputCompressionControl /><PartialPreviewControl />
      {support.has("moderation") && <OptionGroup<Moderation>
        title={t("moderation.title")}
        help={t("moderation.explain")}
        helpTone="info"
        items={moderationItems}
        value={moderation}
        onChange={setModeration}
      />}
    </>
  );

  const handleModeSwitch = (mode: "image" | "video") => {
    if (mode === "video") {
      selectVideoModel("grok-imagine-video");
    } else {
      setImageModel(imageModel);
    }
  };

  if (isComfy) {
    return (
      <div className="right-panel-settings" role="tabpanel">
        <ProviderStatusSelect />
        <ComfyGenerationControls />
      </div>
    );
  }

  return (
    <div className="right-panel-settings" role="tabpanel">
      {provider !== 'kie' && providerStatus && <ProviderStatusSelect />}
      <details className="provider-compat-details">
        <summary>{providerCompat.title}</summary>
        <p>{providerCompat.body}</p>
      </details>
      {isGrok && subscriptionVideoShown(IS_DEV_UI) && (
        <div className="option-group grok-mode-toggle">
          <OptionGroup items={[{ value: "image", label: t("grokMode.image") }, { value: "video", label: t("grokMode.video") }]}
            value={videoModelSelected ? "video" : "image"} onChange={handleModeSwitch} title={t("assetGen.kind")} />
        </div>
      )}
      {videoModelSelected ? (
        <VideoControlsPanel />
      ) : (
      <>
      {isAgyOnly ? null : isGrok ? (
        <>
        <GrokModelPicker />
        <OptionSlotBox slot="size"><GrokSizePicker /></OptionSlotBox>
        </>
      ) : isNai ? (
        <NaiControlsPanel />
      ) : isGeminiApi ? (
        <>
        <OptionGroup<GeminiImageModel>
          title={t("quality.grokModelTitle")}
          items={geminiModelItems}
          value={geminiImageModel}
          onChange={setImageModel}
        />
        <div className="option-group">
          <OptionGroup items={GEMINI_ASPECT_RATIOS} value={geminiSettings.ratio}
            title={t("size.grokAspectTitle")} onChange={ratio => setGeminiSize(ratio, geminiSettings.res)} />
        </div>
        <div className="option-group">
          <OptionGroup items={GEMINI_RESOLUTIONS.map(item => ({ ...item, sub: GEMINI_RATIO_TO_SIZE[geminiSettings.ratio]?.[item.value]?.replace("x", "×") }))}
            title={t("size.grokResolutionTitle")} value={geminiSettings.res} onChange={res => setGeminiSize(geminiSettings.ratio, res)} />
        </div>
        <div className="option-group">
          <OptionGroup title={t("size.title")} items={[
            { value: "preset", label: t("size.title") }, { value: "auto", label: t("size.autoLabel") },
            { value: "custom", label: t("size.customPlus") }]}
            value={geminiCustomOpen || isGeminiCustomSize ? "custom" : isGeminiAuto ? "auto" : "preset"}
            onChange={next => { if (next === "custom") {
                setGeminiDraftW(String(customW));
                setGeminiDraftH(String(customH));
              }
              setGeminiCustomOpen(next === "custom"); if (next === "auto") setSizePreset("auto");
              if (next === "preset") setGeminiSize(geminiSettings.ratio, geminiSettings.res); }} />
          {geminiCustomOpen ? (
            <>
              <div className="option-row size-picker__custom-row">
                <input
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  className="custom-size-input"
                  value={geminiDraftW}
                  onChange={(e) => setGeminiDraftW(e.target.value.replace(/\D/g, ""))}
                  placeholder={t("size.width")}
                />
                <span className="size-picker__dimension-separator" aria-hidden="true">×</span>
                <input
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  className="custom-size-input"
                  value={geminiDraftH}
                  onChange={(e) => setGeminiDraftH(e.target.value.replace(/\D/g, ""))}
                  placeholder={t("size.height")}
                />
              </div>
              {Number(geminiDraftW) > 0 && Number(geminiDraftH) > 0 ? (
                <div className="size-picker__preview">
                  <span>{t("size.normalizedPreview")}</span>
                  <strong>
                    {(() => {
                      const near = nearestGeminiParams(Number(geminiDraftW), Number(geminiDraftH));
                      return `${near.ratio} · ${near.res}`;
                    })()}
                  </strong>
                </div>
              ) : null}
              <button type="button" className="size-picker__save" onClick={applyGeminiCustomSize}>
                {t("settings.apiKeys.save")}
              </button>
            </>
          ) : null}
        </div>
        </>
      ) : (
        <>
        {!foldDetails && imageToolControl}
        {support.has("quality") && support.qualities.length > 1 && <OptionSlotBox slot="quality"><OptionGroup<Quality>
          className={qualityItems.length > 3 ? "quality-options-expanded" : ""}
          title={t("quality.title")}
          items={qualityItems.filter(item => support.qualities.includes(item.value))}
          value={quality}
          onChange={setQuality}
        /></OptionSlotBox>}
        {support.has("size") && <OptionSlotBox slot="size">{provider === "kie" ? <KieSizePicker /> : provider === "fal" ? <FalSizePicker />
          : <SizePicker help={support.contract?.size === "unverified-output" ? t("options.requestSizeHint") : undefined} />}</OptionSlotBox>}
        </>
      )}
      <SizeRatioNote />
      {foldDetails
        ? <details className="form-detail"><summary>{t("form.section.detail")}<span className="form-detail__hint">{t("form.section.detailHint")}</span></summary>{imageToolControl}{formatControls}<FormDetailExtras /></details>
        : formatControls}
      {showMultimodeControls && !isAnyGemini && !isNai && !templateOnly && (
        <div className="option-group multimode-toggle">
          <button
            type="button"
            className={`multimode-toggle__button${multimode ? " active" : ""}`}
            aria-pressed={multimode}
            title={t("multimode.tooltip")}
            onClick={() => setMultimode(!multimode)}
          >
            <span>{t("multimode.label")}</span>
          </button>
        </div>
      )}
      {/* Both are hidden because the behavior is already forced: the payload
          sends n:1 for nai and generation bypasses multimode, and the cost
          model is priced for OpenAI rather than Anlas. */}
      {nodeDefaults || isAnyGemini || isNai || provider === "kie" ? null : <OptionSlotBox slot="count">{templateOnly ? <CountPicker fixed={1} /> : <CountPicker />}</OptionSlotBox>}
      {nodeDefaults || isNai || uiMode === "classic" ? null : <CostLine />}
      </>
      )}
    </div>
  );
}
