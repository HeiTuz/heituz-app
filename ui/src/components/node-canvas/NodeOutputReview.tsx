import { useEffect, useState } from "react";
import type { RunView } from "../../../../shared/run/view";
import type { ImageNodeData } from "../../store/storeTypes";
import { jsonFetch } from "../../lib/api-core";
import { reviewedOutputs } from "../../lib/nodeOutputReview";
import { downloadImage, downloadImageArchive } from "../../lib/nodeSaveImages";
import { useAppStore } from "../../store/useAppStore";
import { useI18n } from "../../i18n";
import { nodeDownloadFailure } from "../../i18n/nodeSave";
import { classifyBatchFailure } from "../../lib/batchFailureReason";
import { Button, StatusNote } from "../ui";
import { costLabel, inputsLabel, settingRows, settlementLabel } from "./nodeOutputReviewLabels";

export function NodeOutputReview({ id, data }: { readonly id: string; readonly data: ImageNodeData }) {
  const { locale, t } = useI18n();
  const sessionId = useAppStore(state => state.activeSessionId);
  const [runs, setRuns] = useState<RunView[]>([]);
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const [focused, setFocused] = useState(0);
  const [busy, setBusy] = useState(false);
  const copy = {
    title: t("nodeOutputReview.title"),
    unavailable: t("nodeOutputReview.unavailable"),
    settings: t("nodeOutputReview.settings"),
    inputs: t("nodeOutputReview.inputs"),
    cost: t("nodeOutputReview.cost"),
    settlement: t("nodeOutputReview.settlement"),
    saveOne: t("nodeOutputReview.saveOne"),
    hold: t("nodeOutputReview.hold"),
  };
  const status = {
    done: t("nodeOutputReview.done"),
    working: t("nodeOutputReview.working"),
    failed: t("nodeOutputReview.failed"),
    skipped: t("nodeOutputReview.skipped"),
    canceled: t("nodeOutputReview.canceled"),
    doubt: t("nodeOutputReview.doubt"),
  };
  const failureLabels = {
    busy: t("batchFailure.kind.busy"), login: t("batchFailure.kind.login"), refused: t("batchFailure.kind.refused"),
    other: t("batchFailure.kind.other"), canceled: t("batchFailure.kind.canceled"), doubt: t("batchFailure.kind.doubt"),
  };
  useEffect(() => {
    if (!sessionId) return;
    let active = true;
    void jsonFetch<{ runs: RunView[] }>(`/api/runs?sessionId=${encodeURIComponent(sessionId)}&limit=100`)
      .then(answer => { if (active) setRuns(answer.runs); }, () => { if (active) setRuns([]); });
    return () => { active = false; };
  }, [sessionId, id, data.batchCells, data.resultExecution, data.pendingRequestId]);
  const outputs = reviewedOutputs(id, data, runs);
  const outputKey = outputs.map(output => `${output.slot}:${output.url ?? ""}`).join("|");
  useEffect(() => { setPicked(new Set()); }, [outputKey]);
  if (!outputs.length) return null;
  const selected = outputs.filter(output => picked.has(output.slot) && output.url).map(output => output.url).filter((url): url is string => url !== null);
  const detail = outputs.find(output => output.slot === focused) ?? outputs[0];
  const save = async () => {
    if (!selected.length || busy) return;
    setBusy(true);
    try {
      if (selected.length === 1) await downloadImage(selected[0]);
      else await downloadImageArchive(selected);
    } catch {
      useAppStore.getState().showToast(nodeDownloadFailure[locale], true);
    } finally {
      setBusy(false);
    }
  };
  const fields = settingRows(detail?.settings, t);
  return <section className="node-output-review nodrag nokey" aria-label={copy.title} data-testid="node-output-review">
    {data.ledgerHold ? <StatusNote tone="warning" live="polite" className="node-output-review__hold">
      {copy.hold} · {t("batchFailure.next.check-result")}
    </StatusNote> : null}
    <div className="node-output-review__body">
      <div className="node-output-review__list" role="list">
        {outputs.map(output => <div role="listitem" key={output.slot} className="node-output-review__item">
          <input type="checkbox" aria-label={t("node.slidePick", { current: output.slot + 1 })} disabled={!output.url}
            checked={Boolean(output.url && picked.has(output.slot))} onChange={() => setPicked(previous => {
              const next = new Set(previous);
              if (next.has(output.slot)) next.delete(output.slot); else next.add(output.slot);
              return next;
            })} />
          <Button variant="ghost" size="sm" aria-current={detail?.slot === output.slot ? "true" : undefined}
            onClick={() => setFocused(output.slot)}>{`${output.slot + 1} · ${output.state === "done" || output.state === "working" ? status[output.state] : failureLabels[classifyBatchFailure({ outcome: output.state, reasonCode: output.reasonCode }).kind]}`}</Button>
        </div>)}
      </div>
      {detail ? <div className="node-output-review__detail">
        {detail.url ? <img src={detail.url} alt="" loading="lazy" width={56} height={56} /> : null}
        <small>{copy.settings}: {fields.join(" · ") || copy.unavailable}</small>
        <small>{copy.inputs}: {inputsLabel(detail.step, t)}</small>
        <small>{copy.cost}: {costLabel(detail.step?.estimate, t)}</small>
        <small>{copy.settlement}: {settlementLabel(detail.state === "doubt"
          ? data.ledgerHold?.state ?? "unknown" : detail.step?.attempts.at(-1)?.state ?? detail.step?.state, t)}</small>
      </div> : null}
    </div>
    <Button variant="secondary" size="sm" className="node-output-review__save" disabled={busy || !selected.length} onClick={() => void save()}>
      {selected.length === 1 ? t("node.saveCurrent") : t("node.savePicked", { count: selected.length })}
    </Button>
  </section>;
}
