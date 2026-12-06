import { useMemo, useState } from "react";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../store/useAppStore";
import { Button, Modal } from "../ui";
import "../../styles/ui-dialogs.css";

type Props = { onClose: () => void; onSelect: (id: string | null) => void };

/** Picks a project (a top-level folder) by name. A press on the scrim closes it as Escape does: it asks nothing and changes nothing. */
export function ProjectSearchPopup({ onClose, onSelect }: Props) {
  const { t } = useI18n();
  const folders = useAppStore((s) => s.assetsFolders);
  const [query, setQuery] = useState("");

  const results = useMemo(() => {
    const roots = folders.filter((f) => f.parentId === null);
    const q = query.trim().toLowerCase();
    return q ? roots.filter((f) => f.name.toLowerCase().includes(q)) : roots;
  }, [folders, query]);

  return (
    <Modal open label={t("project.search")} size="sm" purpose="info" onClose={() => onClose()}>
      <div className="ui-dialog assetgen-popup">
        <input
          type="search"
          value={query}
          placeholder={t("project.searchPlaceholder")}
          aria-label={t("project.search")}
          onChange={(e) => setQuery(e.target.value)}
        />
        <ul role="listbox" aria-label={t("project.select")}>
          <li>
            <button type="button" onClick={() => { onSelect(null); onClose(); }}>
              {t("project.unassigned")}
            </button>
          </li>
          {results.map((f) => (
            <li key={f.id}>
              <button type="button" onClick={() => { onSelect(f.id); onClose(); }}>
                {f.name}
              </button>
            </li>
          ))}
          {results.length === 0 && query.trim() ? (
            <li className="assetgen-popup__empty">{t("project.searchEmpty")}</li>
          ) : null}
        </ul>
        <div className="ui-dialog__actions">
          <Button onClick={() => onClose()}>{t("project.close")}</Button>
        </div>
      </div>
    </Modal>
  );
}
