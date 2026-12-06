import { lazy, Suspense, useEffect, useState, useCallback } from "react";
import { useAppStore } from "../store/useAppStore";
import { useI18n } from "../i18n";
import { FavoriteStarIcon } from "./controls";
import { PromptLibraryRow } from "./PromptLibraryRow";
import { putPromptInNode, useInsertTarget, type PromptInsertTarget } from "../lib/promptInsertTarget";
import { uiFirstRunPickNode } from "../i18n/uiFirstRun";
import { SavePromptPopover } from "./SavePromptPopover";
import { PhosphorIcon } from "./icons/PhosphorIcon";
import { Button, IconButton, TextInput } from "./ui";

type PromptLibraryPanelProps = {
  variant?: "overlay" | "embedded";
  forceOpen?: boolean;
  onRequestClose?: () => void;
  /** Where an inserted prompt goes: a node of the workflow screen, or nothing for the composer. Absent: read from the screen that is open. */
  insertTarget?: PromptInsertTarget | undefined;
};

const LazyPromptImportDialog = lazy(() =>
  import("./PromptImportDialog").then((module) => ({ default: module.PromptImportDialog })),
);

/**
 * What the panel does with a prompt: insert it after what is there, or load it in place of it. The place is the composer, or the selected node
 * of the workflow screen (`insertTarget`; absent: read from the screen that is open); with no node that can take it, the press only says so.
 */
function usePromptPlacement(insertTarget: PromptInsertTarget | undefined, closePanel: () => void) {
  const { t, locale } = useI18n();
  const ownTarget = useInsertTarget();
  const target = insertTarget ?? ownTarget;
  const toggle = useAppStore((s) => s.togglePromptLibrary);
  const setPrompt = useAppStore((s) => s.setPrompt);
  const insertPromptToComposer = useAppStore((s) => s.insertPromptToComposer);
  const clearInsertedPrompts = useAppStore((s) => s.clearInsertedPrompts);
  const showToast = useAppStore((s) => s.showToast);

  const insertPrompt = useCallback(
    (prompt: { id: string; name: string; text: string }) => {
      if (target?.kind === "blocked") { showToast(uiFirstRunPickNode[locale]); return; }
      if (target) putPromptInNode(target, prompt.text, "append");
      else insertPromptToComposer({ id: prompt.id, name: prompt.name || t("promptLibrary.untitled"), text: prompt.text });
      showToast(t("promptLibrary.inserted"));
      closePanel();
    },
    [closePanel, insertPromptToComposer, locale, showToast, t, target],
  );

  /** The row's "load": the prompt replaces the composer's, or the selected node's. */
  const loadPrompt = (text: string) => {
    if (target?.kind === "blocked") { showToast(uiFirstRunPickNode[locale]); return; }
    if (target) putPromptInNode(target, text, "replace");
    else { clearInsertedPrompts(); setPrompt(text); }
    toggle();
  };
  return { insertPrompt, loadPrompt };
}

function usePromptLibraryPanel({ forceOpen = false, onRequestClose, insertTarget }: PromptLibraryPanelProps) {
  const { t } = useI18n();
  const open = useAppStore((s) => s.promptLibraryOpen);
  const toggle = useAppStore((s) => s.togglePromptLibrary);
  const library = useAppStore((s) => s.promptLibrary);
  const loading = useAppStore((s) => s.promptLibraryLoading);
  const loadError = useAppStore((s) => s.promptLibraryLoadError);
  const load = useAppStore((s) => s.loadPromptLibrary);
  const deletePrompt = useAppStore((s) => s.deletePromptFromLibrary);
  const toggleFavorite = useAppStore((s) => s.togglePromptFavorite);

  const [search, setSearch] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

  const visible = forceOpen || open;
  const closePanel = onRequestClose ?? toggle;
  const { insertPrompt, loadPrompt } = usePromptPlacement(insertTarget, closePanel);

  useEffect(() => {
    if (visible) void load();
  }, [visible, load]);

  return { t, visible, closePanel, loadPrompt, library, loading, loadError, load,
    deletePrompt, toggleFavorite, insertPrompt,
    search, setSearch, favoritesOnly, setFavoritesOnly, addOpen, setAddOpen, importOpen, setImportOpen };
}

type PanelState = ReturnType<typeof usePromptLibraryPanel>;

function PanelHeader({ t, closePanel, addOpen, setAddOpen, setImportOpen }: PanelState) {
  return (
        <div className="prompt-library-panel__header">
          <h3>{t("promptLibrary.title")}</h3>
          <div className="prompt-library-panel__actions">
            <Button
              size="sm"
              className="prompt-library-panel__add"
              onClick={() => setAddOpen((v) => !v)}
              title={t("promptLibrary.addNew")}
              label={t("promptLibrary.addNew")}
            >
              +
            </Button>
            <Button
              size="sm"
              className="prompt-library-panel__import"
              onClick={() => setImportOpen(true)}
              title={t("promptLibrary.importFiles")}
              label={t("promptLibrary.importFiles")}
            >
              {t("promptLibrary.import")}
            </Button>
            <IconButton size="sm" variant="ghost" onClick={closePanel} label={t("common.close")} icon={<PhosphorIcon name="x" size={14} />} />
          </div>
          {addOpen && (
            <SavePromptPopover
              text=""
              onClose={() => setAddOpen(false)}
            />
          )}
        </div>
  );
}

function PanelSearch({ t, search, setSearch, favoritesOnly, setFavoritesOnly }: PanelState) {
  return (
        <div className="prompt-library-panel__search">
          <TextInput
            label={t("promptLibrary.search")}
            isLabelHidden
            placeholder={t("promptLibrary.search")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <Button
            size="sm"
            className={`prompt-library-panel__filter-toggle${favoritesOnly ? " active" : ""}`}
            aria-pressed={favoritesOnly}
            title={t("promptLibrary.favorites")}
            onClick={() => setFavoritesOnly((v) => !v)}
            label={t("promptLibrary.favorites")}
          >
            <FavoriteStarIcon filled={favoritesOnly} />
            <span>{t("promptLibrary.favorites")}</span>
          </Button>
        </div>
  );
}

function PanelResults({ t, loading, loadError, load, library, search, favoritesOnly, loadPrompt, insertPrompt, deletePrompt, toggleFavorite }: PanelState) {
  const filtered = library.prompts.filter((p) => {
    if (favoritesOnly && !p.isFavorite) return false;
    if (!search.trim()) return true;
    const term = search.toLowerCase();
    return (
      p.name.toLowerCase().includes(term) ||
      p.text.toLowerCase().includes(term) ||
      p.tags.some((tag) => tag.toLowerCase().includes(term))
    );
  });
  return loading ? (
          <div className="prompt-library-panel__loading">{t("common.loading")}</div>
        ) : loadError ? (
          <div className="prompt-library-panel__empty" role="alert">
            <p>{t("promptLibrary.loadFailed")}</p>
            <Button size="sm" onClick={() => void load()}>{t("gallery.retry")}</Button>
          </div>
        ) : (
          <div className="prompt-library-panel__list">
            {filtered.length === 0 ? (
              <div className="prompt-library-panel__empty">{t("promptLibrary.empty")}</div>
            ) : (
              filtered.map((prompt) => (
                <PromptLibraryRow
                  key={prompt.id}
                  prompt={prompt}
                  onLoad={() => loadPrompt(prompt.text)}
                  onInsert={() => insertPrompt(prompt)}
                  onDelete={() => { void deletePrompt(prompt.id); }}
                  onToggleFavorite={() => { void toggleFavorite(prompt.id); }}
                />
              ))
            )}
          </div>
        );
}

export function PromptLibraryPanel({ variant = "overlay", ...props }: PromptLibraryPanelProps) {
  const panel = usePromptLibraryPanel(props);
  const { visible, closePanel, importOpen, setImportOpen, load } = panel;
  if (!visible) return null;
  return (
    <div className={`prompt-library-panel prompt-library-panel--${variant}`}>
      {variant === "overlay" ? (
        <div className="prompt-library-panel__backdrop" onClick={closePanel} />
      ) : null}
      <div className="prompt-library-panel__drawer">
        <PanelHeader {...panel} />
        <PanelSearch {...panel} />
        <PanelResults {...panel} />
        {importOpen ? (
          <Suspense fallback={null}>
            <LazyPromptImportDialog
              open={importOpen}
              onClose={() => setImportOpen(false)}
              onImported={load}
            />
          </Suspense>
        ) : null}
      </div>
    </div>
  );
}
