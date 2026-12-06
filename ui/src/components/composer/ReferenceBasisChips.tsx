import { useEffect, useRef } from "react";
import { useI18n } from "../../i18n";
import { createText } from "../../i18n/uiCreate";
import type { AttachmentTrayItem } from "../../lib/referenceTray";
import { requestPromptFocus } from "../../store/promptFocus";
import { useAppStore } from "../../store/useAppStore";
import { Token } from "../ui";

/** The attachments that were taken from a stored result (a variation starts this way), with the name of that result. */
function basisItems(items: readonly { readonly kind: string }[]): AttachmentTrayItem[] {
  return items.filter((item): item is AttachmentTrayItem => item.kind === "attachment" && (item as AttachmentTrayItem).source.origin === "result"
    && Boolean((item as AttachmentTrayItem).source.resultFilename));
}

/**
 * "Based on <result>" above the form (flow brief B.1): what the next image starts from, named, and one press on the cross takes that attachment off the
 * tray (the others stay). It only mirrors the tray; the tray's own slot under the prompt still shows the picture and opens the original.
 * The cross that was pressed leaves with its chip, so the focus goes on to the next chip's cross, or to the prompt when it was the last.
 */
export function ReferenceBasisChips() {
  const { locale } = useI18n();
  const trayItems = useAppStore((state) => state.trayItems);
  const removeTrayItem = useAppStore((state) => state.removeTrayItem);
  const based = basisItems(trayItems);
  const list = useRef<HTMLUListElement>(null);
  const removedAt = useRef<number | null>(null);
  useEffect(() => {
    const index = removedAt.current;
    if (index === null) return;
    removedAt.current = null;
    const crosses = list.current?.querySelectorAll("button");
    if (crosses && crosses.length > 0) crosses[Math.min(index, crosses.length - 1)]?.focus();
    else requestPromptFocus();
  }, [based.length]);
  if (based.length === 0) return null;
  return (
    <ul ref={list} className="create-basis" aria-label={createText(locale, "basisLabel")}>
      {based.map((item, index) => {
        const name = item.source.resultFilename!;
        return (
          <li key={item.tokenId} className="create-basis__item">
            <Token label={createText(locale, "basisChip", { name })} icon={<img className="create-basis__thumb" src={item.source.dataUrl} alt="" />}
              onRemove={() => { removedAt.current = index; removeTrayItem(item.tokenId); }} />
          </li>
        );
      })}
    </ul>
  );
}
