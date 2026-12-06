import { useI18n } from "../../i18n";
import { useDirtyPreviewStore } from "../../store/dirtyPreviewStore";
import { useAppStore } from "../../store/useAppStore";

/**
 * The mark a node wears when a run of only what changed would run it again ("changed"), or when that could not be checked ("not
 * checked"). A dot and a word, so it does not rest on colour; the longer sentence is the tooltip. Marks of another session are not shown.
 */
export function DirtyBadge({ nodeId }: { nodeId: string }) {
  const { t } = useI18n();
  const active = useAppStore((state) => state.activeSessionId);
  const mark = useDirtyPreviewStore((state) => (state.sessionId === active ? state.marks[nodeId] ?? null : null));
  if (!mark) return null;
  return (
    <span className="dirty-badge" data-mark={mark} title={mark === "changed" ? t("node.changedHint") : t("node.changedUnknownHint")}>
      {mark === "changed" ? t("node.changed") : t("node.changedUnknown")}
    </span>
  );
}
