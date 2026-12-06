import { webSearchControlShown } from "../lib/webSearchControl";
import { useAppStore } from "../store/useAppStore";
import { useI18n } from "../i18n";
import { Switch } from "./ui";
import { PhosphorIcon } from "./icons/PhosphorIcon";

type WebSearchToggleProps = {
  variant?: "label" | "compact";
};

/** The control's visibility for the current form selection (see `webSearchControlShown`). */
export function useWebSearchControlShown(): boolean {
  const provider = useAppStore((s) => s.provider);
  const imageModel = useAppStore((s) => s.imageModel);
  const imageToolModel = useAppStore((s) => s.imageToolModel);
  const videoModelSelected = useAppStore((s) => s.videoModelSelected);
  const modelCapabilities = useAppStore((s) => s.modelCapabilities);
  return webSearchControlShown({ provider, imageModel, imageToolModel, videoModelSelected, modelCapabilities });
}

export function WebSearchToggle({ variant = "label" }: WebSearchToggleProps) {
  const { t } = useI18n();
  const webSearchEnabled = useAppStore((s) => s.webSearchEnabled);
  const setWebSearchEnabled = useAppStore((s) => s.setWebSearchEnabled);
  const shown = useWebSearchControlShown();
  if (!shown) return null;
  const label = webSearchEnabled ? t("settings.webSearch.on") : t("settings.webSearch.off");

  if (variant === "label") {
    return (
      <Switch
        checked={webSearchEnabled}
        onChange={setWebSearchEnabled}
        label={label}
        className="web-search-toggle web-search-toggle--label"
      />
    );
  }

  return (
    <button
      type="button"
      className={`${variant === "compact" ? "composer__tool " : ""}web-search-toggle web-search-toggle--${variant}${webSearchEnabled ? " is-active" : ""}`}
      onClick={() => setWebSearchEnabled(!webSearchEnabled)}
      aria-pressed={webSearchEnabled}
      aria-label={label}
      title={label}
    >
      {variant === "compact" ? (
        <PhosphorIcon name="globe" size={14} />
      ) : (
        <span>{label}</span>
      )}
    </button>
  );
}
