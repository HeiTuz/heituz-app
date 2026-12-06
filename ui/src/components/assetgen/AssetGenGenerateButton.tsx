import { useSyncExternalStore } from "react";
import { useI18n } from "../../i18n";
import { isGeminiImageModel, isGrokImageModel } from "../../lib/imageModels";
import { useAppStore } from "../../store/useAppStore";

const pendingRequests = new Set<string>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

/** Generate button and the reason it is disabled; lives in the form footer so both stay on screen. */
export function AssetGenGenerateButton({ canGenerate }: { canGenerate: boolean }) {
  const { t } = useI18n();
  const requestKey = useAppStore((s) => {
    const base = [s.assetGenPrompt.trim(), s.assetGenBackground, s.assetGenKind];
    if (s.assetGenKind === "video") {
      return JSON.stringify([...base, s.assetGenVideoDuration, s.assetGenVideoResolution, s.assetGenVideoAspect]);
    }
    const grok = s.assetGenProvider === "grok" || s.assetGenProvider === "grok-api";
    const model = grok ? "grok-imagine-image-2.0"
      : isGrokImageModel(s.imageModel) || isGeminiImageModel(s.imageModel) ? null : s.imageModel;
    return JSON.stringify([...base, s.assetGenProvider, model, s.quality, s.moderation, s.promptMode]);
  });
  const pending = useSyncExternalStore(subscribe, () => pendingRequests.has(requestKey));
  const generate = useAppStore((s) => s.generateAssetGen);
  const onGenerate = async () => {
    if (!canGenerate || pendingRequests.has(requestKey)) return;
    pendingRequests.add(requestKey);
    listeners.forEach((listener) => listener());
    try {
      await generate();
    } finally {
      pendingRequests.delete(requestKey);
      listeners.forEach((listener) => listener());
    }
  };
  return (
    <>
      <button
        type="button"
        className="assetgen-generate"
        disabled={!canGenerate || pending}
        aria-busy={pending}
        aria-describedby={canGenerate ? undefined : "assetgen-generate-hint"} title={canGenerate ? undefined : t("assetGen.generateHint")}
        onClick={() => void onGenerate()}
      >
        {pending ? t("assetGen.generating") : t("assetGen.generate")}
      </button>
      {!canGenerate ? (
        <span hidden id="assetgen-generate-hint">{t("assetGen.generateHint")}</span>
      ) : null}
    </>
  );
}
