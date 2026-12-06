import { lazy, Suspense } from "react";
import { Segmented } from "./ui";
import type { PromptImportState } from "./PromptImportState";
import { PromptImportCuratedPanel } from "./promptImport/PromptImportCuratedPanel";
import { PromptImportDropzone } from "./promptImport/PromptImportDropzone";
import { PromptImportGithubRow } from "./promptImport/PromptImportGithubRow";

const LazyPromptImportDiscoverySection = lazy(() =>
  import("./PromptImportDiscoverySection").then((module) => ({
    default: module.PromptImportDiscoverySection,
  })),
);

/** The ways to bring prompts in: files, a GitHub path, the curated sources and the discovery list. */
export function PromptImportSources({ state }: { state: PromptImportState }) {
  const { t, busy, sourcePanel, setSourcePanel, showUpperSections, loadCuratedSources, setError } = state;
  return (
    <>
      {showUpperSections && (
        <>
          <PromptImportDropzone {...state} />
          <PromptImportGithubRow {...state} />
          <div className="ui-import__tabs">
            <Segmented
              ariaLabel={t("promptLibrary.curatedSources")}
              value={sourcePanel}
              onChange={setSourcePanel}
              items={[
                { value: "curated", label: t("promptLibrary.curatedSources") },
                { value: "discovery", label: t("promptLibrary.discovery") },
              ]}
            />
          </div>
        </>
      )}

      {(showUpperSections ? sourcePanel === "curated" : true) && (
        <PromptImportCuratedPanel {...state} showSourceList={showUpperSections} />
      )}

      {showUpperSections && sourcePanel === "discovery" && (
        <Suspense fallback={<div className="prompt-import-dialog__empty">{t("common.loading")}</div>}>
          <LazyPromptImportDiscoverySection disabled={busy} onError={setError} onSourcesChanged={loadCuratedSources} />
        </Suspense>
      )}
    </>
  );
}
