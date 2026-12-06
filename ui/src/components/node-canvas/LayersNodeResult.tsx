import { memo } from "react";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../store/useAppStore";
import { layersErrorKind } from "../../lib/layers";
import { layersNodeFailureText } from "../../lib/layersNodeMessages";
import { splitInFlight, splitIsStale, type SplitItem, type SplitNodeState, type SplitSource } from "../../lib/splitNode";
import { CheckIcon } from "../controls/CheckIcon";
import { SplitNodeStatus } from "./SplitNodeStatus";
import { SplitThumb } from "./SplitThumb";
import { ReusePicksButton } from "./ReusePicksButton";

type Translate = ReturnType<typeof useI18n>["t"];

function itemLabel(t: Translate, item: SplitItem): string {
  return item.role === "base" ? t("layers.base") : item.name || t("layers.layerNumber", { index: String(Math.max(1, item.index - 1)) });
}

export interface LayersNodeResultProps {
  readonly id: string;
  readonly split: SplitNodeState;
  readonly source: SplitSource;
}

/**
 * What a layers node shows: the cancel and check buttons for a request an earlier version left open, what the request is doing, the files that came back with
 * the one handed downstream marked, and the notes on the result (out of date, capped, transparent). Choosing a file only changes which one the node hands on: it is free.
 */
export const LayersNodeResult = memo(function LayersNodeResult({ id, split, source }: LayersNodeResultProps) {
  const { t, locale } = useI18n();
  const cancel = useAppStore((state) => state.cancelLayersNode);
  const check = useAppStore((state) => state.checkLayersNode), pick = useAppStore((state) => state.pickSplitItem);
  const open = splitInFlight(split);
  const doubt = split.state === "doubt";
  const picked = split.items.find((item) => item.filename === split.pick?.filename);
  const layerCount = Math.max(0, split.items.length - 1);
  const stale = splitIsStale(split, source);
  const failure = split.state === "failed" || doubt ? layersNodeFailureText(split.code ?? (doubt ? "FAL_SUBMISSION_UNKNOWN" : null)) : "";
  // A request refused for its price (over the cap the user set) was not sent and cost nothing: the user decides what to do next, so it is told in amber like a doubt.
  const needsDecision = doubt || layersErrorKind({ code: split.code }) === "spendCap";
  const number = (value: number) => new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(value);
  return <div className="layers-node__result">
    <SplitNodeStatus testId="layers-node-status" text={open ? (split.state === "submitting" ? t("layersNode.submitting") : t("layers.runningHint")) : null} />
    {!open && failure ? <small role={doubt ? "status" : "alert"} className={needsDecision ? "split-node__notice" : "split-node__problem"} data-testid="layers-node-error">{failure}</small> : null}
    {split.items.length ? <>
      <small data-testid="layers-node-summary">{layerCount > 0 ? t("layers.done", { count: number(split.items.length), layers: number(layerCount) }) : t("layers.doneOnlyBase")}</small>
      {split.billed?.amount != null && split.estimate?.amount != null ? <small data-testid="layers-node-billed">{t("layers.billed", { amount: number(split.billed.amount), max: number(split.estimate.amount) })}</small> : null}
      {split.capped && split.options ? <small className="split-node__notice">{t("layers.capped", { max: number(split.options.maxImages) })}</small> : null}
      {stale ? <small className="split-node__notice" data-testid="layers-node-stale">{t("layersNode.stale")}</small> : null}
      <ul className="split-node__items nodrag nowheel" aria-label={t("layers.resultList")} data-testid="layers-node-items">
        {split.items.map((item) => <li key={item.filename}>
          <button type="button" className={`split-node__item${item.filename === picked?.filename ? " is-picked" : ""}`} aria-pressed={item.filename === picked?.filename} disabled={open}
            title={itemLabel(t, item)} data-testid="layers-node-item" data-filename={item.filename} onClick={() => pick(id, item.filename)}>
            <SplitThumb src={item.thumb ?? item.url} transparent={item.role === "layer"} />
            {item.filename === picked?.filename ? <span className="split-node__check" aria-hidden="true"><CheckIcon size={12} /></span> : null}
            <span>{itemLabel(t, item)}</span>
          </button>
        </li>)}
      </ul>
      {picked?.role === "layer" ? <small data-testid="layers-node-alpha">{t("layersNode.alphaNote")}</small> : null}
      <ReusePicksButton upstreamId={id} />
    </> : null}
    {open || doubt ? <div className="video-node__actions">
      {open ? <button className="btn nodrag" type="button" data-testid="layers-node-cancel" onClick={() => void cancel(id)}>{t("layers.cancel")}</button>
        : <button className="btn is-primary nodrag" type="button" data-testid="layers-node-check" onClick={() => void check(id)}>{t("layers.check")}</button>}
    </div> : null}
  </div>;
});
