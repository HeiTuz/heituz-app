import { useCallback, useEffect, useState } from "react";
import {
  getPromptImportCuratedSources,
  refreshPromptImportCuratedSource,
  searchPromptImportCurated,
  type PromptCuratedSource,
  type PromptImportCandidate,
} from "../../lib/api";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../store/useAppStore";
import { runImportStep, type PromptImportStatus } from "./promptImportStatus";

/** The curated source list, which of them are ticked, and the list loaded again each time the dialog opens. */
function useCuratedSourceList(open: boolean) {
  const [curatedSources, setCuratedSources] = useState<PromptCuratedSource[]>([]);
  const [selectedSourceIds, setSelectedSourceIds] = useState<Set<string>>(new Set());

  const loadCuratedSources = useCallback(async () => {
    const data = await getPromptImportCuratedSources();
    setCuratedSources(data.sources);
    setSelectedSourceIds(new Set());
  }, []);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void getPromptImportCuratedSources()
      .then((data) => {
        if (cancelled) return;
        setCuratedSources(data.sources);
        setSelectedSourceIds(new Set());
      })
      .catch(() => {
        if (!cancelled) setCuratedSources([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  return { curatedSources, selectedSourceIds, setSelectedSourceIds, loadCuratedSources };
}

/** Curated sources: the list, the search over the ticked ones, the refresh of one, and which source panel shows. */
export function usePromptImportCurated(
  open: boolean,
  { setError }: PromptImportStatus,
  addPreviewCandidates: (next: PromptImportCandidate[]) => void,
) {
  const { t } = useI18n();
  const showToast = useAppStore((s) => s.showToast);
  const list = useCuratedSourceList(open);
  const { selectedSourceIds } = list;
  const [curatedQuery, setCuratedQuery] = useState("");
  const [curatedBusy, setCuratedBusy] = useState(false);
  const [curatedWarnings, setCuratedWarnings] = useState<string[]>([]);
  const [sourcePanel, setSourcePanel] = useState<"curated" | "discovery">("curated");

  const searchCurated = useCallback(async () => {
    setCuratedWarnings([]);
    await runImportStep(setCuratedBusy, setError, t("promptLibrary.importFailed"), async () => {
      const result = await searchPromptImportCurated({
        q: curatedQuery.trim(),
        sourceIds: [...selectedSourceIds],
      });
      addPreviewCandidates(result.results);
      setCuratedWarnings(result.warnings);
      if (result.results.length === 0) setError(t("promptLibrary.noCuratedResults"));
    });
  }, [addPreviewCandidates, curatedQuery, selectedSourceIds, setError, t]);

  const refreshSource = useCallback(
    async (sourceId: string) => {
      setCuratedWarnings([]);
      await runImportStep(setCuratedBusy, setError, t("promptLibrary.importFailed"), async () => {
        const result = await refreshPromptImportCuratedSource({ sourceId });
        setCuratedWarnings(result.warnings);
        showToast(t("promptLibrary.curatedRefreshed", { count: result.candidateCount }));
      });
    },
    [setError, showToast, t],
  );

  return { ...list, curatedQuery, setCuratedQuery, curatedBusy, curatedWarnings, sourcePanel, setSourcePanel, searchCurated, refreshSource };
}
