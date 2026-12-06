import type { ReactNode } from "react";
import type { ShownActionView } from "../../hooks/useResultActions";
import type { ResultActionId, ShownGroups } from "../../lib/resultActions/catalog";
import { Button, MoreMenu, type MenuEntry, type MenuItem } from "../ui";
import { useReasonNote, type ReasonNote } from "./ActionReasons";
import "../../styles/ui-results.css";

/**
 * The row every surface draws for one result (plan 2.4): the main actions big, "save" beside them, and the rest under one "more" menu. The
 * names, the order and the tier of each come from `useResultActions`, so the same result reads the same wherever it is shown. Something
 * that cannot run now stays in the row, disabled, with its reason as the hint. `extraItems` are the actions that only some results have
 * (a video's, the file's), drawn under the dictionary's in the same menu.
 */
export interface ResultActionRowProps {
  readonly groups: ShownGroups<ShownActionView>;
  readonly run: (id: ResultActionId) => Promise<void>;
  readonly moreLabel: string;
  readonly extraItems?: readonly MenuItem[];
  /** A request that is running stays beside the buttons while the menu that started it is closed. */
  readonly pending?: ReactNode;
  readonly className?: string;
}

function ActionButton({ view, variant, run, why }: { view: ShownActionView; variant: "primary" | "secondary"; run: ResultActionRowProps["run"]; why: ReasonNote }) {
  return (
    <Button variant={variant} disabled={!view.available} isLoading={view.busy} title={view.reason ?? undefined} aria-describedby={why.describedBy(view)} onClick={() => void run(view.id)}>
      {view.label}
    </Button>
  );
}

/** The dictionary's "more" actions as menu items; the one that throws a file away is drawn as destructive. */
export function moreEntriesOf(views: readonly ShownActionView[], run: ResultActionRowProps["run"], extra: readonly MenuItem[] = []): MenuEntry[] {
  const own: MenuItem[] = views.map((view) => ({
    id: view.id, label: view.label, disabled: !view.available || view.busy, description: view.reason ?? undefined,
    destructive: view.id === "trash", onSelect: () => void run(view.id),
  }));
  return extra.length > 0 ? [...own, { type: "divider" }, ...extra] : own;
}

export function ResultActionRow({ groups, run, moreLabel, extraItems, pending, className }: ResultActionRowProps) {
  const entries = moreEntriesOf(groups.more, run, extraItems);
  // A button that is off says why in words under the row (a hint is nothing on a phone); the "more" menu says it under its items already.
  const why = useReasonNote([...groups.primary, ...groups.secondary]);
  return (
    <div className={className ?? "result-actions"}>
      {groups.primary.map((view) => <ActionButton key={view.id} view={view} variant="primary" run={run} why={why} />)}
      {groups.secondary.map((view) => <ActionButton key={view.id} view={view} variant="secondary" run={run} why={why} />)}
      {pending}
      {entries.length > 0 ? <MoreMenu className="result-row__more" label={moreLabel} items={entries} /> : null}
      {why.note}
    </div>
  );
}
