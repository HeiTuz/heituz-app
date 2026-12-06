import { Button } from "../ui";
import { useI18n } from "../../i18n";
import { useAttentionItems } from "../../lib/attentionItems";
import { useAppStore } from "../../store/useAppStore";
import { AttentionRow } from "../hold/AttentionRow";
import { useHoldActions } from "../hold/useHoldActions";

const SHOWN = 3;

/** The requests waiting on a check, first few of them, with the way to the full list. Nothing is shown while none waits. */
export function HomeHoldCard() {
  const { t } = useI18n();
  const items = useAttentionItems();
  const openHoldCenter = useAppStore((state) => state.openHoldCenter);
  const { recheck, anew } = useHoldActions();
  if (items.length === 0) return null;
  return (
    <section className="home-attention" aria-labelledby="home-attention-title">
      <div className="home-attention__heading">
        <h2 id="home-attention-title">{t("home.attention.title", { n: items.length })}</h2>
        <Button size="sm" className="home-attention__all" onClick={() => openHoldCenter()}>{t("home.attention.openAll")}</Button>
      </div>
      <ul className="home-attention__list">
        {items.slice(0, SHOWN).map((item) => (
          <AttentionRow key={item.key} item={item} variant="compact" onRecheck={recheck} onAnew={anew} />
        ))}
      </ul>
    </section>
  );
}
