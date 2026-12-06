import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../../i18n";
import type { ImageNodeData } from "../../store/storeTypes";
import { AssetMediaLightbox } from "../assetgen/AssetMediaLightbox";
import { getCapabilities } from "../../lib/api-capabilities";
import { useAppStore } from "../../store/useAppStore";
import { NodeBatchFailures } from "./NodeBatchFailures";
import { feedsSaveNode } from "../../lib/nodeSaveImages";

function changeCount(id: string, n: number, limit: number | null) {
  const state = useAppStore.getState(), node = state.graphNodes.find(item => item.id === id);
  if (!node || !limit || !Number.isInteger(n) || n < 1 || n > limit || state.nodeRunPlan || node.data.status === "pending") return;
  state.recordGraphHistory("node-count");
  useAppStore.setState({ graphNodes: state.graphNodes.map(item => item.id === id ? { ...item, data: { ...item.data, n } } : item) });
  state.scheduleGraphSave();
}

export function NodeBatchResults({ id, data }: { id: string; data: ImageNodeData }) {
  const { t } = useI18n();
  const [index, setIndex] = useState(0), [open, setOpen] = useState(false);
  const [limit, setLimit] = useState<number | null>(null);
  // `checking` until the capabilities answer; `unknown` when they fail or do not name a limit, so the picker never sits
  // disabled without a reason.
  const [limitState, setLimitState] = useState<"checking" | "ready" | "unknown">("checking"), [attempt, setAttempt] = useState(0);
  const running = useAppStore(state => state.nodeRunPlan !== null || state.nodeBatchRunning);
  const toSave = useAppStore(state => feedsSaveNode(id, state.graphNodes, state.graphEdges));
  useEffect(() => { let active = true; setLimitState("checking"); void getCapabilities().then(value => {
    const max = value.limits?.maxGeneratedImages;
    if (!active) return;
    if (typeof max === "number" && Number.isInteger(max) && max > 0) { setLimit(max); setLimitState("ready"); } else setLimitState("unknown");
  }, () => { if (active) setLimitState("unknown"); }); return () => { active = false; }; }, [attempt]);
  if (data.video) return null;
  const count = data.n ?? 1;
  const images = data.batchImages ?? [], chosen = images[Math.min(index, images.length - 1)];
  return <div className="node-image-options node-batch-results nodrag nokey" onKeyDown={event => { if (!['Escape', 'Tab'].includes(event.key)) event.stopPropagation(); }}>
    <label>{t("node.countLabel")}<select value={count} disabled={!limit || running || data.status === "pending" || data.status === "reconciling"}
      onChange={event => changeCount(id, Number(event.target.value), limit)}>{Array.from({ length: limit ?? count }, (_, i) => i + 1).map(value => <option key={value} value={value}>{value}</option>)}</select></label>
    {limitState === "checking" ? <small role="status">{t("node.countChecking")}</small> : null}
    {limitState === "unknown" ? <span className="node-batch-results__limit-failed" role="status">
      <small>{t("node.countUnknown")}</small>
      <button type="button" className="btn" onClick={() => setAttempt(value => value + 1)}>{t("node.countRetry")}</button>
    </span> : null}
    {count > 1 || images.length > 1 ? <small>{t("node.batchResults", { done: images.length, total: data.batchTotal ?? Math.max(count, images.length) })}</small> : null}
    <NodeBatchFailures id={id} data={data} />
    {chosen && !toSave ? <><label>{t("node.zoomImage")}<select value={Math.min(index, images.length - 1)} onChange={event => setIndex(Number(event.target.value))}>
      {images.map((image, i) => <option key={image.nodeId} value={i}>{i + 1} / {images.length}</option>)}
    </select></label><button type="button" className="btn" onClick={() => setOpen(true)}>{t("node.zoomImage")}</button></> : null}
    {open && chosen && !toSave ? createPortal(<div className="nokey" onClick={event => event.stopPropagation()}>
      <AssetMediaLightbox item={{ image: chosen.url, url: chosen.url, filename: chosen.url.replace(/^\/generated\//, ""), prompt: data.prompt, mediaType: "image" }}
        showAssetActions={false} onClose={() => setOpen(false)} />
    </div>, document.body) : null}
  </div>;
}
