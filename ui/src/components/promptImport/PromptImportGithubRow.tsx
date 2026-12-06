import { lazy, Suspense } from "react";
import type { PromptImportCandidate } from "../../lib/api";
import { Button, TextInput } from "../ui";

const LazyPromptImportFolderSection = lazy(() =>
  import("../PromptImportFolderSection").then((module) => ({
    default: module.PromptImportFolderSection,
  })),
);

type Props = {
  t: (key: string, vars?: Record<string, string | number>) => string;
  githubInput: string;
  setGithubInput: (value: string) => void;
  busy: boolean;
  previewGithub: () => Promise<void>;
  addPreviewCandidates: (next: PromptImportCandidate[]) => void;
  setError: (error: string | null) => void;
};

/** A GitHub path to preview, and the folder import that reads the same path. */
export function PromptImportGithubRow({ t, githubInput, setGithubInput, busy, previewGithub, addPreviewCandidates, setError }: Props) {
  return (
    <>
      <div className="ui-import__row">
        <TextInput
          id="prompt-import-github"
          label={t("promptLibrary.importGithubLabel")}
          value={githubInput}
          onValueChange={setGithubInput}
          placeholder="owner/repo:path/to/prompts.md"
        />
        <Button onClick={() => void previewGithub()} disabled={busy || !githubInput.trim()}>
          {t("promptLibrary.importPreview")}
        </Button>
      </div>

      <Suspense fallback={null}>
        <LazyPromptImportFolderSection
          input={githubInput}
          disabled={busy}
          onCandidates={addPreviewCandidates}
          onError={setError}
        />
      </Suspense>
    </>
  );
}
