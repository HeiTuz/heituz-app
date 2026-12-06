import type { PhosphorName } from "../../components/icons/phosphorPaths";
import type { GenerateItem } from "../../types";
import { isVideoItem } from "../videoMedia";

/**
 * The result action dictionary: which actions a result has, what each is called, and where each sits on every surface that shows
 * a result. Pure model (no React, no store). Labels and reasons are keys only; the one place that turns them into words is
 * `hooks/useResultActions.ts`. Nothing here sends a request: an action that costs something (run again) is run by the
 * surface that owns it, from a press, behind its own confirmation.
 */

export type ResultActionId =
  | "vary" | "rerun" | "restore" | "edit" | "editCanvas" | "toWorkflowNew" | "toWorkflowAppend"
  | "toVideo" | "addReference" | "save" | "copy" | "info" | "showInLibrary" | "compare" | "trash";

export type ResultSurface = "create" | "sequenceCell" | "libraryTile" | "libraryInfo" | "styles" | "agent";
export type ActionTier = "primary" | "secondary" | "more";

/** What the surface knows that the result does not. */
export interface ResultActionContext {
  readonly surface: ResultSurface;
  /** The result's request has an attempt in doubt (`isHeldResult`). */
  readonly held: boolean;
  readonly workflowSessionOpen: boolean;
  /** Set only while the library is in selection mode: how many tiles are picked. */
  readonly selectionCount?: number;
  /** Reserved: no rule reads it yet. */
  readonly devUi: boolean;
}

export type UnavailableReason = "held" | "noWorkflowSession" | "needsTwo" | "notImage";
export type Availability = { readonly ok: true } | { readonly ok: false; readonly reasonKey: `result.unavailable.${string}` };

export interface ResultActionDef {
  readonly id: ResultActionId;
  readonly labelKey: `result.action.${ResultActionId}`;
  readonly icon: PhosphorName;
  /** The tier this action has on a surface, or null when the surface does not list it. */
  tierOn(surface: ResultSurface): ActionTier | null;
  availability(item: GenerateItem, ctx: ResultActionContext): Availability;
}

export interface ShownAction {
  readonly def: ResultActionDef;
  readonly availability: Availability;
}

export interface ShownGroups<T = ShownAction> {
  readonly primary: T[];
  readonly secondary: T[];
  readonly more: T[];
}

const ok: Availability = { ok: true };
const no = (reason: UnavailableReason): Availability => ({ ok: false, reasonKey: `result.unavailable.${reason}` });

/** The "more" menu of a result that stands on its own (the create result, an info panel, a sequence cell, a library tile). */
const FULL_MORE: readonly ResultActionId[] = [
  "rerun", "restore", "addReference", "toVideo", "toWorkflowNew", "toWorkflowAppend", "editCanvas", "copy", "info", "trash",
];

interface SurfaceLayout {
  readonly primary: readonly ResultActionId[];
  readonly secondary: readonly ResultActionId[];
  readonly more: readonly ResultActionId[];
}

const FULL: SurfaceLayout = { primary: ["vary", "edit"], secondary: ["save"], more: FULL_MORE };

/** The placement table (plan 2.4). The order inside a tier is the order the buttons are drawn in. */
export const RESULT_LAYOUT: Readonly<Record<ResultSurface, SurfaceLayout>> = {
  create: FULL,
  sequenceCell: FULL,
  libraryInfo: FULL,
  // Compare is a selection-mode action: `actionsFor` lists it only while `selectionCount` is set.
  libraryTile: { ...FULL, more: [...FULL_MORE, "compare"] },
  styles: { primary: ["edit", "vary"], secondary: ["save"], more: ["toWorkflowNew"] },
  agent: { primary: ["edit", "toWorkflowNew"], secondary: ["save"], more: ["showInLibrary", "vary", "trash"] },
};

function tierIn(surface: ResultSurface, id: ResultActionId): ActionTier | null {
  const layout = RESULT_LAYOUT[surface];
  if (layout.primary.includes(id)) return "primary";
  if (layout.secondary.includes(id)) return "secondary";
  return layout.more.includes(id) ? "more" : null;
}

/** These work on a picture; a video result gets "works on images only". The others take either. */
const IMAGE_ONLY: ReadonlySet<ResultActionId> = new Set([
  "rerun", "restore", "edit", "editCanvas", "toWorkflowNew", "toWorkflowAppend", "toVideo",
]);

/** The rules every action shares, then the one that is its own. Order: a video first, then a request in doubt, then the action's own. */
function availabilityOf(id: ResultActionId, item: GenerateItem, ctx: ResultActionContext): Availability {
  if (IMAGE_ONLY.has(id) && isVideoItem(item)) return no("notImage");
  // Only "run again" sends the same request once more; it never runs over an attempt that may already be billed.
  if (id === "rerun" && ctx.held) return no("held");
  if (id === "toWorkflowAppend" && !ctx.workflowSessionOpen) return no("noWorkflowSession");
  if (id === "compare" && ctx.selectionCount !== 2) return no("needsTwo");
  return ok;
}

const def = (id: ResultActionId, icon: PhosphorName): ResultActionDef => ({
  id,
  labelKey: `result.action.${id}`,
  icon,
  tierOn: (surface) => tierIn(surface, id),
  availability: (item, ctx) => availabilityOf(id, item, ctx),
});

/** The fifteen actions, in the order their labels are listed in the plan. */
export const RESULT_ACTIONS: readonly ResultActionDef[] = [
  def("vary", "sparkles"),
  def("rerun", "arrow-clockwise"),
  def("restore", "arrow-counter-clockwise"),
  def("edit", "pencil-simple"),
  def("editCanvas", "selection"),
  def("toWorkflowNew", "flow-arrow"),
  def("toWorkflowAppend", "plus"),
  def("toVideo", "video-camera"),
  def("addReference", "paperclip"),
  def("save", "download-simple"),
  def("copy", "copy"),
  def("info", "info"),
  def("showInLibrary", "image"),
  def("compare", "sliders-horizontal"),
  def("trash", "trash"),
];

const BY_ID: ReadonlyMap<ResultActionId, ResultActionDef> = new Map(RESULT_ACTIONS.map((entry) => [entry.id, entry]));

export function resultActionDef(id: ResultActionId): ResultActionDef {
  return BY_ID.get(id)!;
}

/** Whether `id` may run on `item` now. A press that reaches a surface's runner is checked against this, not against what was drawn. */
export function availabilityFor(id: ResultActionId, item: GenerateItem, ctx: ResultActionContext): Availability {
  return resultActionDef(id).availability(item, ctx);
}

/** Compare needs a selection to compare: it is listed only while the library is in selection mode. */
const listedIn = (id: ResultActionId, ctx: ResultActionContext): boolean => id !== "compare" || ctx.selectionCount !== undefined;

/** What a surface draws for `item`: the three tiers in the table's order, each action with whether it can run now and why not. */
export function actionsFor(item: GenerateItem, ctx: ResultActionContext): ShownGroups {
  const layout = RESULT_LAYOUT[ctx.surface];
  const shown = (ids: readonly ResultActionId[]): ShownAction[] => ids
    .filter((id) => listedIn(id, ctx))
    .map((id) => ({ def: resultActionDef(id), availability: availabilityFor(id, item, ctx) }));
  return { primary: shown(layout.primary), secondary: shown(layout.secondary), more: shown(layout.more) };
}
