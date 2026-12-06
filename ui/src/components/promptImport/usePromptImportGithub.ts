import { useCallback, useState } from "react";
import { previewPromptImport, type PromptImportCandidate } from "../../lib/api";
import { useI18n } from "../../i18n";
import { runImportStep, type PromptImportStatus } from "./promptImportStatus";

/** The GitHub path field and its preview. */
export function usePromptImportGithub(status: PromptImportStatus, addPreviewCandidates: (next: PromptImportCandidate[]) => void) {
  const { t } = useI18n();
  const { setBusy, setError } = status;
  const [githubInput, setGithubInput] = useState("");

  const previewGithub = useCallback(async () => {
    if (!githubInput.trim()) return;
    await runImportStep(setBusy, setError, t("promptLibrary.importFailed"), async () => {
      const preview = await previewPromptImport({
        source: { kind: "github", input: githubInput.trim() },
      });
      addPreviewCandidates(preview.candidates);
    });
  }, [addPreviewCandidates, githubInput, setBusy, setError, t]);

  return { githubInput, setGithubInput, previewGithub };
}
