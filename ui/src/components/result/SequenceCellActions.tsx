import { useI18n } from "../../i18n";
import { editSessionText } from "../../i18n/uiEditSession";
import { useResultActions } from "../../hooks/useResultActions";
import { resultMediaSource } from "../../lib/resultMediaActions";
import type { GenerateItem } from "../../types";
import { ResultActionRow } from "./ResultActionRow";
import { useResultInfo } from "./useResultInfo";
import "../../styles/ui-edit-session.css";

/**
 * The picked cell of a sequence, large, with its action row: vary and edit first, save beside them, the rest under "more". The row is the
 * same one the result under the create screen has (`ResultActionRow`), so a cell reads like any other result; run again, add to the open
 * workflow, split and info are listed here too now that the shared handlers (and this cell's own details dialog) can run them.
 */
export function SequenceCellActions({ item, index }: { readonly item: GenerateItem; readonly index: number }) {
  const { t, locale } = useI18n();
  const info = useResultInfo();
  const { groups, run } = useResultActions(item, "sequenceCell", { handlers: info.handlers });
  return (
    <section className="sequence-cell" aria-label={editSessionText(locale, "cellActionsAria", { index })} data-testid="sequence-cell-actions" aria-live="off">
      <img className="sequence-cell__preview" src={resultMediaSource(item)} alt={t("canvas.resultAlt")} decoding="async" />
      <ResultActionRow className="sequence-cell__actions" groups={groups} run={run} moreLabel={editSessionText(locale, "cellMore")} />
      {info.dialog}
    </section>
  );
}
