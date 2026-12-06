import { useMemo, useState } from "react";
import { useI18n } from "../../i18n";
import { resultsText } from "../../i18n/uiResults";
import { useResultActions, type ShownActionView } from "../../hooks/useResultActions";
import { openInNewWorkflow } from "../../lib/resultActions/handlers";
import { downloadResult } from "../../lib/resultMediaActions";
import type { GenerateItem } from "../../types";
import { Button } from "../ui";
import { useReasonNote } from "../result/ActionReasons";
import { CompareView } from "./CompareView";
import { useLibraryDelete } from "./useLibraryDelete";
import type { LibraryResults } from "./useLibraryResults";

/**
 * Favourite every picked result, or take the favourite off when they all are one. One at a time (a favourite is toggled on the server per file),
 * and only the ones whose state is the one that changes.
 */
async function favoriteAll(picked: readonly GenerateItem[], toggle: (item: GenerateItem) => Promise<void>): Promise<void> {
  const allFavorite = picked.every((item) => item.isFavorite);
  for (const item of picked) if (Boolean(item.isFavorite) === allFavorite) await toggle(item);
}

/**
 * The bar under the results header while Select mode is on: how many are picked, and what to do with them. "Compare" is the dictionary's (it
 * needs exactly two); "save" and "to a new workflow" are the dictionary's names for what the whole pick does; favourite, select all, move to the
 * trash and cancel are the selection's own. The two actions that only read (compare) or only move (save, workflow) send nothing.
 */
export function SelectBar({ results }: { results: LibraryResults }) {
  const { t, locale } = useI18n();
  const { select, favorites, view } = results;
  const { remove, pickedItems } = useLibraryDelete(results);
  const [comparing, setComparing] = useState(false);
  const picked = pickedItems();
  const count = picked.length;
  const handlers = useMemo(() => ({ compare: () => { setComparing(true); } }), []);
  // The dictionary names the actions from any result; the picked ones decide whether each can run.
  const { groups, run } = useResultActions(picked[0] ?? view.current, "libraryTile", { selectionCount: count, handlers });
  const named = (id: ShownActionView["id"]): ShownActionView | undefined => [...groups.primary, ...groups.secondary, ...groups.more].find((entry) => entry.id === id);
  const save = named("save"), workflow = named("toWorkflowNew"), compare = named("compare");
  // Compare waits for exactly two: the bar says so in words (a hint is nothing on a phone) and the button is described by them.
  const why = useReasonNote(compare ? [compare] : [], "library-selectbar__why");
  return (
    <div className="library-selectbar" role="toolbar" aria-label={t("library.selectBarAria")} data-library-selectbar>
      <span className="library-selectbar__count" role="status" aria-live="polite">{t("library.selectCount", { count })}</span>
      <Button className="library-selectbar__all" disabled={select.allPicked || select.total === 0} onClick={select.selectAll}>{t("library.selectAll")}</Button>
      {compare ? <Button className="library-selectbar__compare" disabled={!compare.available} title={compare.reason ?? undefined} aria-describedby={why.describedBy(compare)} onClick={() => void run("compare")}>{compare.label}</Button> : null}
      <Button className="library-selectbar__favorite" disabled={count === 0} onClick={() => void favoriteAll(picked, favorites.toggleFavorite)}>{resultsText(locale, "bulkFavorite")}</Button>
      {save ? <Button className="library-selectbar__save" disabled={count === 0} onClick={() => picked.forEach((item) => downloadResult(item))}>{save.label}</Button> : null}
      {workflow ? <Button className="library-selectbar__workflow" disabled={count === 0} onClick={() => void openInNewWorkflow(picked, t)}>{workflow.label}</Button> : null}
      <Button className="library-selectbar__trash" disabled={count === 0} onClick={() => void remove(picked, false)}>{t("library.selectTrash")}</Button>
      <Button className="library-selectbar__cancel" variant="ghost" onClick={select.exit}>{t("library.selectCancel")}</Button>
      {why.note}
      {comparing && picked.length === 2 ? <CompareView items={[picked[0]!, picked[1]!]} onClose={() => setComparing(false)} /> : null}
    </div>
  );
}
