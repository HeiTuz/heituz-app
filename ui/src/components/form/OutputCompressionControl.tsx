import { useAppStore } from "../../store/useAppStore";
import { useI18n } from "../../i18n";

export function OutputCompressionControl() {
  const { t } = useI18n();
  const enabled = useAppStore((state) => state.imageLaneControls?.outputCompression === true && state.provider === "oauth" && state.format !== "png");
  const value = useAppStore((state) => state.outputCompression);
  if (!enabled) return null;
  return <label className="option-group output-compression-control">
    <span className="section-title">{t("format.compression")}: {value ?? t("format.compressionDefault")}</span>
    <input type="range" min={0} max={100} step={1} value={value ?? 100}
      aria-label={t("format.compression")} onChange={(event) => useAppStore.setState({ outputCompression: Number(event.target.value) })} />
  </label>;
}
