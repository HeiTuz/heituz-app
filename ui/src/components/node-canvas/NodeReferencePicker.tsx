import { useEffect, useId, useState } from "react";
import { useI18n } from "../../i18n";
import { nodeReferenceCopy } from "../../i18n/nodeReference";
import { getHistory, type HistoryCursor } from "../../lib/api-history";
import { getAssets } from "../../lib/api-assets";
import { assetReferenceChoices, historyReferenceChoices, type NodeReferenceChoice } from "../../lib/nodeReferenceLibrary";
import { Button, Modal } from "../ui";
import type { ReferenceLoadOutcome } from "./useNodeReferenceLoad";

type Source = "results" | "assets";
type Cursor = string | HistoryCursor | null;
async function readPage(source: Source, cursor: Cursor) {
  if (source === "results") {
    const page = await getHistory({ limit: 60, ...(cursor && typeof cursor !== "string" ? { cursor } : {}) });
    return { items: historyReferenceChoices(page.items), next: page.nextCursor ?? null };
  }
  const page = await getAssets({ kind: null, folderId: null, tag: null, q: "", limit: 60, cursor: typeof cursor === "string" ? cursor : null });
  return { items: assetReferenceChoices(page.assets), next: page.nextCursor };
}

export function NodeReferencePicker({ disabled, onClose, onChoose }: {
  disabled: boolean; onClose(): void; onChoose(choice: NodeReferenceChoice): Promise<ReferenceLoadOutcome>;
}) {
  const { locale } = useI18n(), copy = nodeReferenceCopy[locale];
  const [source, setSource] = useState<Source>("results"), [cursor, setCursor] = useState<Cursor>(null);
  const [next, setNext] = useState<Cursor>(null), [retry, setRetry] = useState(0);
  const [items, setItems] = useState<NodeReferenceChoice[]>([]), [loading, setLoading] = useState(true), [error, setError] = useState(false);
  const titleId = useId();
  useEffect(() => {
    let active = true;
    setLoading(true); setError(false);
    void readPage(source, cursor).then(page => {
      if (!active) return;
      setItems(previous => [...new Map([...(cursor ? previous : []), ...page.items].map(item => [JSON.stringify(item.paths), item])).values()]);
      setNext(page.next);
    }).catch(() => { if (active) setError(true); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [source, cursor, retry]);
  const choose = async (item: NodeReferenceChoice) => {
    if (disabled) return;
    const result = await onChoose(item);
    if (result === "loaded") onClose();
    else if (result === "failed") setError(true);
  };
  // The picker is a child of a node, so its keys would reach the canvas: everything but Escape and Tab stops at the wrapper (the Modal is in the top layer, the React tree is not).
  return <Modal open onClose={() => onClose()} labelledBy={titleId} size="xl" purpose="info" className="node-studio-dialog">
    <div className="node-reference-picker nodrag nokey" onKeyDown={event => { if (event.key !== "Escape" && event.key !== "Tab") event.stopPropagation(); }}>
      <header><h2 id={titleId}>{copy.title}</h2><Button variant="secondary" size="sm" onClick={onClose}>{copy.cancel}</Button></header>
      <div className="node-reference-picker__sources" role="group" aria-label={copy.library}>
        {(["results", "assets"] as const).map(value => <Button key={value} variant={source === value ? "primary" : "secondary"} size="sm" aria-pressed={source === value}
          disabled={disabled} onClick={() => { if (source !== value) { setSource(value); setCursor(null); setNext(null); setItems([]); } }}>{copy[value]}</Button>)}
      </div>
      <div className="node-reference-picker__grid">
        {items.map(item => <button key={item.id} type="button" disabled={disabled || loading} onClick={() => void choose(item)} title={item.name}>
          <img src={item.thumbnail} alt="" loading="lazy" /><span>{item.name}</span>{item.paths.length > 1 ? <small>{item.paths.length}</small> : null}
        </button>)}
      </div>
      {loading ? <p role="status">{copy.loading}</p> : null}
      {error ? <div role="alert"><p>{copy.failed}</p><Button variant="secondary" size="sm" disabled={disabled || loading} onClick={() => setRetry(value => value + 1)}>{copy.retry}</Button></div> : null}
      {!loading && !error && items.length === 0 ? <p>{copy.empty}</p> : null}
      {next && !error ? <Button variant="secondary" size="sm" disabled={loading || disabled} onClick={() => setCursor(next)}>{copy.more}</Button> : null}
    </div>
  </Modal>;
}
