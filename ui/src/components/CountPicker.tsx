import { useI18n } from "../i18n";
import { MAX_GENERATION_COUNT } from "../lib/generationLimits";
import { useAppStore } from "../store/useAppStore";
import { OptionGroup } from "./OptionGroup";
import { firstRenderGoesAlone } from "../lib/accountCountConsent";
/** `fixed`: the lane makes this many images per request whatever is picked (a template-only lane makes one); the picker shows it, locked. */
export function CountPicker({ fixed }: { fixed?: number } = {}) {
  const count = useAppStore(s => s.count);
  const setCount = useAppStore(s => s.setCount);
  const uiMode = useAppStore(s => s.uiMode);
  const multimodeEnabled = useAppStore(s => s.multimode);
  const maxImages = useAppStore(s => s.multimodeMaxImages);
  const setMaxImages = useAppStore(s => s.setMultimodeMaxImages);
  const firstAlone = useAppStore(s => firstRenderGoesAlone(s));
  const { t } = useI18n();
  if (fixed !== undefined) {
    // The reason is in words beside the locked control, not only in a tooltip.
    return <div title={t("count.fixedOne")}><OptionGroup title={t("count.title")} items={[{ value: String(fixed), label: String(fixed) }]} value={String(fixed)}
      onChange={() => {}} disabled help={t("count.fixedOne")} /></div>;
  }
  const multimode = uiMode === "classic" && multimodeEnabled;
  const value = multimode ? maxImages : count;
  return <OptionGroup title={t(multimode ? "multimode.maxStages" : "count.title")}
    items={Array.from({ length: MAX_GENERATION_COUNT }, (_, i) => ({ value: String(i + 1), label: String(i + 1) }))}
    value={String(value)} onChange={next => (multimode ? setMaxImages : setCount)(Number(next))}
    help={[value >= 5 ? t(multimode ? "multimode.highCountHint" : "count.highCountHint") : "", firstAlone ? t("imageLane.firstAlone") : ""].filter(Boolean).join(" ") || undefined} />;
}
