import { useMemo, useState } from "react";
import { useI18n } from "../i18n";
import { usePromptImportCandidates } from "./promptImport/usePromptImportCandidates";
import { usePromptImportCommit } from "./promptImport/usePromptImportCommit";
import { usePromptImportFiles } from "./promptImport/usePromptImportFiles";
import { usePromptImportSources } from "./promptImport/usePromptImportSources";

export type PromptImportStateArgs = {
  open: boolean;
  onClose: () => void;
  onImported: () => Promise<void>;
};

/** Everything the import dialog knows and does: the four steps (receive files, look for prompts, pick candidates, save) joined, sharing the busy flag and the error line. */
export function usePromptImportState({ open, onClose, onImported }: PromptImportStateArgs) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [forceShowSources, setForceShowSources] = useState(false);
  const status = useMemo(() => ({ setBusy, setError }), []);

  const picks = usePromptImportCandidates();
  const files = usePromptImportFiles({ open, status, addPreviewCandidates: picks.addPreviewCandidates });
  const sources = usePromptImportSources({ open, status, addPreviewCandidates: picks.addPreviewCandidates });
  const save = usePromptImportCommit({
    status,
    candidates: picks.candidates,
    selected: picks.selected,
    selectOnlyCandidate: picks.selectOnlyCandidate,
    onClose,
    onImported,
  });

  const hasResults = picks.candidates.length > 0;
  return {
    t,
    busy,
    error,
    setError,
    forceShowSources,
    setForceShowSources,
    hasResults,
    showUpperSections: !hasResults || forceShowSources,
    ...picks,
    ...files,
    ...sources,
    ...save,
  };
}

export type PromptImportState = ReturnType<typeof usePromptImportState>;
