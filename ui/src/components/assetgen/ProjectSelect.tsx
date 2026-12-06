import { Select } from "../controls/Select";
import { useEffect, useState } from "react";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../store/useAppStore";
import { Button } from "../ui";
import { ProjectSearchPopup } from "./ProjectSearchPopup";

export function ProjectSelect() {
  const { t } = useI18n();
  const folders = useAppStore((s) => s.assetsFolders);
  const selectedProjectId = useAppStore((s) => s.selectedProjectId);
  const setSelectedProject = useAppStore((s) => s.setSelectedProject);
  const loadAssetFolders = useAppStore((s) => s.loadAssetFolders);
  const createAssetFolder = useAppStore((s) => s.createAssetFolder);
  const [searchOpen, setSearchOpen] = useState(false);

  useEffect(() => { void loadAssetFolders(); }, [loadAssetFolders]);

  // Reset stale selection when the folder disappears (deleted elsewhere).
  useEffect(() => {
    if (selectedProjectId && folders.length > 0 && !folders.some((f) => f.id === selectedProjectId)) {
      setSelectedProject(null);
    }
  }, [folders, selectedProjectId, setSelectedProject]);

  const roots = folders.filter((f) => f.parentId === null);

  const onNewProject = async () => {
    const name = window.prompt(t("project.newPrompt"));
    if (!name || !name.trim()) return;
    const ok = await createAssetFolder(name.trim(), null);
    if (ok) {
      await loadAssetFolders();
      const created = useAppStore.getState().assetsFolders.find((f) => f.parentId === null && f.name === name.trim());
      if (created) setSelectedProject(created.id);
    }
  };

  return (
    <div className="assetgen-field assetgen-project">
      <span className="assetgen-field__label" id="assetgen-project-label">{t("project.select")}</span>
      <Select items={[{ value: "", label: t("project.unassigned") }, ...roots.map(folder => ({ value: folder.id, label: folder.name }))]}
        value={selectedProjectId ?? ""} onChange={value => setSelectedProject(value || null)} ariaLabel={t("project.select")} />
      <div className="assetgen-project__actions">
        <Button onClick={() => void onNewProject()}>{t("project.new")}</Button>
        <Button onClick={() => setSearchOpen(true)}>{t("project.search")}</Button>
      </div>
      {searchOpen ? (
        <ProjectSearchPopup onClose={() => setSearchOpen(false)} onSelect={(id) => setSelectedProject(id)} />
      ) : null}
    </div>
  );
}
