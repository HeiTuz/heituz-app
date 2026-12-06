import { useMemo, useRef, useState } from "react";
import { useI18n } from "../i18n";
import type { PhosphorName } from "../components/icons/phosphorPaths";
import { IS_DEV_UI } from "../lib/devMode";
import { isHeldResult } from "../lib/heldResult";
import {
  actionsFor, availabilityFor,
  type ResultActionContext, type ResultActionId, type ResultSurface, type ShownAction, type ShownGroups,
} from "../lib/resultActions/catalog";
import { DEFAULT_RESULT_HANDLERS } from "../lib/resultActions/handlers";
import { createInFlightGuard, type InFlightGuard } from "../lib/resultActions/inFlight";
import { runResultAction, type ResultActionHandlers } from "../lib/resultActions/run";
import { useAppStore } from "../store/useAppStore";
import { useEditSession } from "../store/storeEditSession";
import { useFormRunStore } from "../store/formRunState";
import { useWorkTarget } from "../store/workTarget";
import type { GenerateItem } from "../types";

/** One action as a surface draws it: its words, its icon, and, when it cannot run now, why. */
export interface ShownActionView {
  readonly id: ResultActionId;
  readonly icon: PhosphorName;
  readonly label: string;
  readonly available: boolean;
  /** The words for why it cannot run; null when it can. */
  readonly reason: string | null;
  /** It was pressed and has not finished: a surface shows it busy. Pressing it again does nothing until it has. */
  readonly busy: boolean;
}

export interface ResultActionsExtra {
  /** Library selection mode: how many tiles are picked (compare is listed only then). */
  readonly selectionCount?: number;
  /**
   * The surface's own implementations of the actions that need its state (see `ResultActionDeps`). They win over the shared defaults
   * (`lib/resultActions/handlers.ts`: save, copy, trash, show in library, run again, add to the open workflow).
   */
  readonly handlers?: ResultActionHandlers;
  /** Actions this surface does not list now (the canvas details hide "area edit" while the canvas is the screen). */
  readonly hidden?: readonly ResultActionId[];
}

export interface ResultActionsApi {
  readonly groups: ShownGroups<ShownActionView>;
  /**
   * Runs an action that can run now; one that cannot does nothing, and neither does one that is still running from an earlier press (an action that
   * spends credits runs once per press, however fast the button is pressed). Rejects with `ResultActionNotWired` when the surface gave no handler.
   */
  readonly run: (id: ResultActionId) => Promise<void>;
}

const EMPTY: ShownGroups<ShownActionView> = { primary: [], secondary: [], more: [] };
const NONE: ReadonlySet<ResultActionId> = new Set();

/** What `run.ts` implements itself; every other action is listed only where a handler (the surface's, or a shared default) can run it. */
const BUILT_IN: ReadonlySet<ResultActionId> = new Set<ResultActionId>(["vary", "restore", "addReference", "toWorkflowNew", "toVideo", "edit", "editCanvas"]);

/**
 * What a result's actions are on a surface, with the words, and the way to run one. The context is read from the stores and
 * nothing is requested: holds and the open workflow session are only looked at. An action
 * that nothing can run on this surface (a "compare" with no selection to compare, an "info" with no dialog) is not listed rather than listed and
 * refused. The two dynamic translations below are the only ones, and are registered in the dictionary contract.
 */
export function useResultActions(item: GenerateItem | null, surface: ResultSurface, extra: ResultActionsExtra = {}): ResultActionsApi {
  const { t } = useI18n();
  const classicHolds = useAppStore((state) => state.classicHolds);
  const templateHolds = useFormRunStore((state) => state.templateHolds);
  const workflowSessionOpen = useAppStore((state) => state.activeSessionId !== null);
  const { selectionCount, handlers, hidden } = extra;
  const wired = useMemo<ResultActionHandlers>(() => ({ ...DEFAULT_RESULT_HANDLERS, ...handlers }), [handlers]);
  const [busyIds, setBusyIds] = useState<ReadonlySet<ResultActionId>>(NONE);
  const guard = useRef<InFlightGuard<ResultActionId> | null>(null);
  guard.current ??= createInFlightGuard<ResultActionId>(setBusyIds);
  const context = useMemo<ResultActionContext | null>(() => item && ({
    surface,
    held: isHeldResult(item, classicHolds, templateHolds),
    workflowSessionOpen,
    ...(selectionCount === undefined ? {} : { selectionCount }),
    devUi: IS_DEV_UI,
  }), [item, surface, classicHolds, templateHolds, workflowSessionOpen, selectionCount]);
  const view = ({ def, availability }: ShownAction): ShownActionView => ({
    id: def.id,
    icon: def.icon,
    label: t(def.labelKey),
    available: availability.ok,
    reason: availability.ok ? null : t(availability.reasonKey),
    busy: busyIds.has(def.id),
  });
  const shown = item && context ? actionsFor(item, context) : null;
  const listed = ({ def }: ShownAction): boolean => (BUILT_IN.has(def.id) || wired[def.id as keyof ResultActionHandlers] !== undefined)
    && !hidden?.includes(def.id);
  const groups: ShownGroups<ShownActionView> = shown
    ? { primary: shown.primary.filter(listed).map(view), secondary: shown.secondary.filter(listed).map(view), more: shown.more.filter(listed).map(view) }
    : EMPTY;
  const run = async (id: ResultActionId): Promise<void> => {
    if (!item || !context || !availabilityFor(id, item, context).ok) return;
    await guard.current?.run(id, () => runResultAction(id, item, {
      ...wired,
      t,
      surface,
      openEditSession: useEditSession.getState().open,
      offerTarget: useWorkTarget.getState().offerTarget,
    }));
  };
  return { groups, run };
}
