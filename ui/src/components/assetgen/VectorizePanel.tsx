import { NumberSelect } from "../controls/NumberSelect";
import { Select } from "../controls/Select";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../store/useAppStore";
import { requestVectorize } from "../../lib/api-assets";
import type { GenerateItem } from "../../types";
import { Button, Modal } from "../ui";
import "../../styles/ui-dialogs.css";

const PRESETS = ["auto", "flat", "detailed", "mono"] as const;
type Preset = (typeof PRESETS)[number];

const DEFAULTS = { colorPrecision: 8, filterSpeckle: 4, cornerThreshold: 60 };

type TraceResult = { filePath: string; pathCount: number; bytes: number };

function makeDerivedItem(source: GenerateItem, filePath: string): GenerateItem {
  const url = `/generated/${encodeURIComponent(filePath)}`;
  return {
    ...source,
    image: url,
    url,
    filename: filePath,
    mediaType: "image",
    kind: "edit",
    requestId: `derived:${filePath}`,
    createdAt: Date.now(),
    providerUrl: null,
  };
}

/** Hands the traced file to the browser the way a link with `download` does. */
function downloadFile(url: string, name: string): void {
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
}

function formatKb(bytes: number): string {
  return `${Math.round(bytes / 1024)}KB`;
}

export function VectorizePanel() {
  const { t } = useI18n();
  const item = useAppStore((s) => s.vectorizeTarget);
  const close = useAppStore((s) => s.setVectorizeTarget);
  const addDerivedItem = useAppStore((s) => s.addAssetGenDerivedItem);
  const selectedProjectId = useAppStore((s) => s.selectedProjectId);
  const showToast = useAppStore((s) => s.showToast);
  const abortRef = useRef<AbortController | null>(null);
  // Written synchronously during render so the promise guards see the NEW target
  // even before the passive abort effect below has run.
  const targetRef = useRef<string | null>(item?.filename ?? null);
  targetRef.current = item?.filename ?? null;
  const closePanel = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    close(null);
  }, [close]);
  const titleId = useId();
  const [preset, setPreset] = useState<Preset>("auto");
  const [colorPrecision, setColorPrecision] = useState(DEFAULTS.colorPrecision);
  const [filterSpeckle, setFilterSpeckle] = useState(DEFAULTS.filterSpeckle);
  const [cornerThreshold, setCornerThreshold] = useState(DEFAULTS.cornerThreshold);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<TraceResult | null>(null);

  useEffect(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setRunning(false);
    setError(null);
    setResult(null);
  }, [item?.filename]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const onRun = useCallback(() => {
    if (!item?.filename || running) return;
    const filename = item.filename;
    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);
    setError(null);
    // Only send a knob the user actually moved. Sending the defaults would count
    // as an override server-side and silently bypass the tuned preset - the same
    // asset traced 9430 paths through the panel versus 722 through the API.
    requestVectorize({
      source: filename,
      preset,
      ...(colorPrecision !== DEFAULTS.colorPrecision ? { colorPrecision } : {}),
      ...(filterSpeckle !== DEFAULTS.filterSpeckle ? { filterSpeckle } : {}),
      ...(cornerThreshold !== DEFAULTS.cornerThreshold ? { cornerThreshold } : {}),
      projectId: selectedProjectId,
      signal: controller.signal,
    })
      .then((res) => {
        if (abortRef.current !== controller || targetRef.current !== filename) return; // stale: newer trace, close, or target change
        if (!res.filePath) throw new Error(t("vectorize.saveError"));
        setResult({ filePath: res.filePath, pathCount: res.pathCount, bytes: res.bytes });
        addDerivedItem(makeDerivedItem(item, res.filePath));
        showToast(t("vectorize.saved"));
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (abortRef.current !== controller || targetRef.current !== filename) return; // stale failure must not paint the new run
        const message = err instanceof Error ? err.message : t("vectorize.saveError");
        setError(message);
        showToast(message, true);
      })
      .finally(() => {
        if (abortRef.current !== controller || targetRef.current !== filename) return; // a newer run or target owns `running`
        abortRef.current = null;
        setRunning(false);
      });
  }, [item, running, preset, colorPrecision, filterSpeckle, cornerThreshold, selectedProjectId, addDerivedItem, showToast, t]);

  if (!item) return null;
  const src = item.url || item.image;
  const resultUrl = result ? `/generated/${encodeURIComponent(result.filePath)}` : null;

  return (
    // A trace in progress is stopped by closing (closePanel aborts it): Escape does that, a press on the scrim does not.
    <Modal open labelledBy={titleId} size="xl" purpose="form" onClose={closePanel}>
      <div className="ui-dialog vectorize-panel keying-dialog">
        <header className="keying-panel__head">
          <h2 id={titleId}>{t("vectorize.title")}</h2>
          <span className="keying-panel__hint">{t("vectorize.hint")}</span>
        </header>
        <div className="keying-panel__compare" aria-busy={running}>
          <figure className="keying-panel__preview">
            <figcaption className="keying-panel__preview-label">{t("vectorize.original")}</figcaption>
            <div className="keying-panel__stage keying-panel__stage--original">
              <img src={src ?? ""} alt={t("vectorize.originalAlt")} />
            </div>
          </figure>
          <figure className="keying-panel__preview">
            <figcaption className="keying-panel__preview-label">{t("vectorize.result")}</figcaption>
            <div className="keying-panel__stage">
              {resultUrl ? (
                <img src={resultUrl} alt={t("vectorize.resultAlt")} />
              ) : (
                <span className="keying-panel__loading" role="status">
                  {running ? t("vectorize.running") : t("vectorize.idle")}
                </span>
              )}
            </div>
          </figure>
        </div>
        <Select items={PRESETS.map(value => ({ value, label: t(`vectorize.preset_${value}`) }))}
          value={preset} onChange={setPreset} ariaLabel={t("vectorize.preset")} />
        {result ? (
          <p className="vectorize-panel__stats" role="status">
            {t("vectorize.stats", { paths: String(result.pathCount), size: formatKb(result.bytes) })}
          </p>
        ) : null}
        <details className="keying-panel__advanced">
          <summary>{t("vectorize.advanced")}</summary>
          <div className="keying-panel__controls">
            <label>
              {t("vectorize.colorPrecision")} <output>{colorPrecision}</output>
              <NumberSelect min={1} max={8} value={colorPrecision} ariaLabel={t("vectorize.colorPrecision")} onChange={setColorPrecision} />
            </label>
            <label>
              {t("vectorize.filterSpeckle")} <output>{filterSpeckle}</output>
              <NumberSelect min={0} max={32} value={filterSpeckle} ariaLabel={t("vectorize.filterSpeckle")} onChange={setFilterSpeckle} />
            </label>
            <label>
              {t("vectorize.cornerThreshold")} <output>{cornerThreshold}</output>
              <NumberSelect min={0} max={180} value={cornerThreshold} ariaLabel={t("vectorize.cornerThreshold")} onChange={setCornerThreshold} />
            </label>
            <Button
              className="keying-panel__reset"
              onClick={() => {
                setColorPrecision(DEFAULTS.colorPrecision);
                setFilterSpeckle(DEFAULTS.filterSpeckle);
                setCornerThreshold(DEFAULTS.cornerThreshold);
              }}
            >
              {t("vectorize.reset")}
            </Button>
          </div>
        </details>
        <footer className="keying-panel__actions">
          {error ? <span className="keying-panel__save-error" role="alert">{error}</span> : null}
          <Button variant="primary" disabled={running || !item.filename} onClick={onRun}>
            {running ? t("vectorize.running") : t("vectorize.run")}
          </Button>
          {resultUrl ? <Button onClick={() => downloadFile(resultUrl, result?.filePath ?? "")}>{t("vectorize.download")}</Button> : null}
          <Button onClick={closePanel}>{t("project.close")}</Button>
        </footer>
      </div>
    </Modal>
  );
}
