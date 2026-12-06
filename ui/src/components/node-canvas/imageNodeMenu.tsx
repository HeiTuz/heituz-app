import type { MenuEntry } from "../ui";
import { PhosphorIcon } from "../icons/PhosphorIcon";

type Translate = (key: string, vars?: Record<string, string | number>) => string;

export interface NodeMenuFlags {
  /** The node holds a finished result. */
  readonly ready: boolean;
  /** The result is a video: an image can be turned into a video, a video cannot. */
  readonly video: boolean;
  readonly busy: boolean;
  /** A node held by the ledger offers no run of any kind. */
  readonly held: boolean;
  /** Nodes lie upstream of this one, so "run up to here" means something. */
  readonly canRunUpstream: boolean;
  readonly planRunning: boolean;
}

export interface NodeMenuActions {
  readonly addChild: () => void;
  readonly newVariation: () => void;
  readonly duplicateBranch: () => void;
  readonly animate: () => void;
  readonly runUpstream: () => void;
  readonly runDirty: () => void;
  readonly remove: () => void;
}

/**
 * "Branch": every way of making a node out of this one (a child that reads the result, a new variant beside it, a copy as a new branch root).
 * They are one control because they answer one question, "what next from this result?", and only a finished node can answer it.
 */
export function nodeBranchEntries(t: Translate, flags: NodeMenuFlags, actions: NodeMenuActions): MenuEntry[] {
  return [
    { id: "child", label: t("node.addChildTitle"), onSelect: actions.addChild },
    { id: "variation", label: t("node.newVariation"), description: t("node.newVariationTitle"), onSelect: actions.newVariation, disabled: flags.busy },
    { id: "duplicate", label: t("node.duplicateBranchTitle"), onSelect: actions.duplicateBranch },
  ];
}

/** The rest of the node's actions: a paid video from the result, the runs that reach upstream, and delete (alone at the end, as the one that cannot be undone from here). */
export function nodeMoreEntries(t: Translate, flags: NodeMenuFlags, actions: NodeMenuActions): MenuEntry[] {
  const entries: MenuEntry[] = [];
  if (flags.ready && !flags.video) {
    entries.push({
      id: "animate", label: t("node.animateTitle", { fallback: "Animate" }), onSelect: actions.animate, disabled: flags.busy,
      // A film strip, not a play triangle: this starts a paid video generation from the image rather than playing anything.
      icon: <PhosphorIcon name="film-strip" size={15} />,
    });
  }
  if (flags.canRunUpstream && !flags.held) {
    entries.push(
      { id: "run-upstream", label: t("node.runUpstream"), description: t("node.runUpstreamTitle"), onSelect: actions.runUpstream, disabled: flags.busy || flags.planRunning },
      { id: "run-dirty", label: t("node.runDirty"), description: t("node.runDirtyTitle"), onSelect: actions.runDirty, disabled: flags.busy || flags.planRunning },
    );
  }
  if (entries.length > 0) entries.push({ type: "divider" });
  entries.push({ id: "delete", label: t("node.deleteTitle"), onSelect: actions.remove, destructive: true, icon: <PhosphorIcon name="trash" size={15} /> });
  return entries;
}
