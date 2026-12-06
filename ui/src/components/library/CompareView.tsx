import { useI18n } from "../../i18n";
import { resultsText } from "../../i18n/uiResults";
import { resultMediaSource } from "../../lib/resultMediaActions";
import { isVideoItem } from "../../lib/videoMedia";
import type { GenerateItem } from "../../types";
import { PhosphorIcon } from "../icons/PhosphorIcon";
import { IconButton, Modal } from "../ui";

/**
 * Two results side by side, at the same size, each with its own prompt. It only looks: nothing here sends a request. Closing it (the button, Esc, a
 * press outside) leaves the library as it was, in selection mode with the same two picked, so the user can pick two others or go on with the bulk row.
 */
function Side({ item, label }: { readonly item: GenerateItem; readonly label: string }) {
  const { t, locale } = useI18n();
  const source = resultMediaSource(item);
  return (
    <figure className="library-compare__side">
      <div className="library-compare__media">
        {!source ? <p>{resultsText(locale, "compareMissing")}</p>
          : isVideoItem(item)
            ? <video src={source} poster={item.thumb || undefined} controls playsInline preload="metadata" />
            : <img src={source} alt={`${label}: ${item.prompt?.trim() || t("gallery.imageAltFallback")}`} decoding="async" />}
      </div>
      <figcaption>
        <strong>{label}</strong>
        {item.prompt ? <span className="library-compare__prompt">{item.prompt}</span> : null}
      </figcaption>
    </figure>
  );
}

export function CompareView({ items, onClose }: { readonly items: readonly [GenerateItem, GenerateItem]; readonly onClose: () => void }) {
  const { t, locale } = useI18n();
  return (
    <Modal open labelledBy="library-compare-title" size="xl" purpose="info" onClose={() => onClose()} data-testid="library-compare">
      <div className="ui-dialog library-compare">
        <header className="ui-dialog__head">
          <h2 id="library-compare-title" className="ui-dialog__title">{resultsText(locale, "compareTitle")}</h2>
          <IconButton label={t("common.close")} icon={<PhosphorIcon name="x" size={16} />} onClick={onClose} />
        </header>
        <div className="library-compare__sides">
          <Side item={items[0]} label={resultsText(locale, "compareFirst")} />
          <Side item={items[1]} label={resultsText(locale, "compareSecond")} />
        </div>
      </div>
    </Modal>
  );
}
