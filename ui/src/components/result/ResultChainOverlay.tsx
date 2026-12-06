import type { MouseEvent } from "react";
import { useI18n } from "../../i18n";
import { useResultActions, type ShownActionView } from "../../hooks/useResultActions";
import type { ResultActionId, ResultSurface } from "../../lib/resultActions/catalog";
import type { GenerateItem } from "../../types";
import { PhosphorIcon } from "../icons/MenuIcons";
import { IconButton } from "../ui";
import "../../styles/ui-results.css";

/**
 * The result actions as a row of icon buttons, for the surfaces that show results small: a library tile, a card of recent results on the
 * home screen, and the history strip (for the result it has selected). What a result gets, in which order and under which name is the result
 * action dictionary's (`useResultActions`); a small surface draws the few that fit (the dictionary's minimum for a hover: vary, edit, save),
 * and an action that cannot run on this result is not drawn.
 */

/** The actions every small surface lists, in the dictionary's order. */
export const RESULT_ACTION_IDS: readonly ResultActionId[] = ["vary", "edit", "save"];

interface ResultChainOverlayProps {
  readonly item: GenerateItem;
  /** The CSS class of the row: the library tile and the home card show it over the image, the strip beside its thumbnails. */
  readonly className?: string;
  /** Only these actions, when the surface has room for fewer. */
  readonly only?: readonly ResultActionId[];
  /** Whose layout of the dictionary this row follows. The small surfaces share the library tile's. */
  readonly surface?: ResultSurface;
}

export function ResultChainOverlay({ item, className = "gallery__chain-overlay", only = RESULT_ACTION_IDS, surface = "libraryTile" }: ResultChainOverlayProps) {
  const { t } = useI18n();
  const { groups, run } = useResultActions(item, surface);
  const views: ShownActionView[] = [...groups.primary, ...groups.secondary, ...groups.more].filter((view) => only.includes(view.id) && (view.available || view.busy));
  const press = (view: ShownActionView, event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    void run(view.id);
  };
  if (views.length === 0) return null;
  return (
    <div className={className} role="group" aria-label={t("chain.ariaLabel")}>
      {views.map((view) => (
        <IconButton key={view.id} className="gallery__chain-btn" variant="ghost" label={view.label} title={view.label} isLoading={view.busy}
          icon={<PhosphorIcon name={view.icon} />} onClick={(event) => press(view, event)} />
      ))}
    </div>
  );
}
