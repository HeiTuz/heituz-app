import { useAppStore } from "../../store/useAppStore";
import { useI18n } from "../../i18n";
import { useClassicPartialPreview } from "../../lib/classicPartialPreview";

export function PartialPreviewControl() {
  const { t } = useI18n();
  const available = useAppStore((state) => state.provider === "oauth" && (state.imageLaneControls?.partialImages ?? 0) > 0);
  const enabled = useAppStore((state) => state.partialPreview === true);
  if (!available) return null;
  return <label className="option-group">
    <span><input type="checkbox" checked={enabled} onChange={(event) => useAppStore.setState({ partialPreview: event.target.checked })} /> {t("imageLane.partialPreview")}</span>
    <span className="option-help">{t("imageLane.partialCost")}</span>
  </label>;
}

export function useActiveClassicPartial(): string | undefined {
  const frames = useClassicPartialPreview((state) => state.frames);
  const active = useAppStore((state) => state.inFlight);
  return active.map((job) => frames[job.id]).filter(Boolean).at(-1);
}

export function ClassicPartialPreview({ image }: { readonly image: string }) {
  const { t } = useI18n();
  return <figure className="classic-partial-preview"><img src={image} alt={t("imageLane.partialPreview")} /><figcaption>{t("imageLane.partialPending")}</figcaption></figure>;
}
