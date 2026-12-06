import { useImagePixelSize } from "../hooks/useImagePixelSize";
import { useI18n } from "../i18n";

export function ImagePixelSize({ src }: { src: string | null | undefined }) {
  const { t } = useI18n();
  const pixels = useImagePixelSize(src);
  return <span className="result-meta">{t("pixels.actual")}: {pixels ?? t("pixels.unknown")}</span>;
}
