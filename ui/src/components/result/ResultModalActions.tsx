import { useResultActions } from "../../hooks/useResultActions";
import type { GenerateItem } from "../../types";
import { Button } from "../ui";
import { useReasonNote } from "./ActionReasons";

/** At the foot of the details dialog: put the result's setup back in the form, or add it as a reference. The words, the reason an action is off and its busy state come from the result action dictionary. Nothing is sent. */
export function ResultModalActions({ item, onClose }: { item: GenerateItem; onClose: () => void }) {
  const { groups, run } = useResultActions(item, "libraryInfo");
  const views = groups.more.filter((view) => view.id === "restore" || view.id === "addReference");
  const why = useReasonNote(views);
  if (!item.filename || item.mediaType === "video") return null;
  return (
    <footer className="metadata-modal__actions">
      {views.map((view) => (
        <Button key={view.id} disabled={!view.available} isLoading={view.busy} title={view.reason ?? undefined} aria-describedby={why.describedBy(view)} onClick={() => { onClose(); void run(view.id); }}>{view.label}</Button>
      ))}
      {why.note}
    </footer>
  );
}
