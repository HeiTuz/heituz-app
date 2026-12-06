import { memo } from "react";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../store/useAppStore";
import { segmentNodeFailureText } from "../../lib/segmentNodeMessages";
import { promotedSegmentNameOf, splitInFlight, splitIsStale, type SplitItem, type SplitNodeState, type SplitSource } from "../../lib/splitNode";
import { CheckIcon } from "../controls/CheckIcon";
import { SplitNodeStatus } from "./SplitNodeStatus";
import { SplitThumb } from "./SplitThumb";
import { CloudLoginButton } from "../settings/CreditAccount";
import { ReusePicksButton } from "./ReusePicksButton";
import { useBusyItem } from "./useBusyItem";

type Translate = ReturnType<typeof useI18n>["t"];

const itemLabel = (t: Translate, item: SplitItem): string => item.name || t("segmentNode.pieceNumber", { index: String(item.index) });

export interface SegmentNodeResultProps {
  readonly id: string;
  readonly split: SplitNodeState;
  readonly source: SplitSource;
  /** A cut-out is being copied into the library: the pick is about to change, and another cannot be started. */
  readonly promoting: boolean;
}

/**
 * What a segment node shows below its title: the run button, what the segmentation is doing, the cut-outs with the one handed downstream marked, and the notes
 * on the result (out of date, transparent). Picking a cut-out copies it into the library, which is free and local; running is the only thing that reaches the cloud.
 */
export const SegmentNodeResult = memo(function SegmentNodeResult({ id, split, source, promoting }: SegmentNodeResultProps) {
  const { t } = useI18n();
  const run = useAppStore((state) => state.runSegmentNode), pick = useAppStore((state) => state.pickSegmentItem);
  const [clicked, pickItem] = useBusyItem<string>();
  const open = splitInFlight(split);
  const signedOut = split.state === "signedOut";
  const failed = split.state === "failed";
  const picked = split.sourceHash && split.pick ? split.items.find((item) => promotedSegmentNameOf(split.sourceHash!, item.index) === split.pick!.filename) : undefined;
  const stale = splitIsStale(split, source);
  const ready = split.state === "ready";
  // A finished result of this very picture needs no run: the cloud keeps it, and a second request would only read it back.
  const canRun = !open && !signedOut && (!ready || stale);
  return <div className="segment-node__result">
    <SplitNodeStatus testId="segment-node-status" text={open ? (split.state === "submitting" ? t("segmentNode.submitting") : t("segments.processing")) : null} />
    <SplitNodeStatus testId="segment-node-promoting" text={promoting ? t("segmentNode.promoting") : null} />
    {failed ? <small role="alert" className="split-node__problem" data-testid="segment-node-error">{segmentNodeFailureText(split.code)}</small> : null}
    {signedOut ? <div className="segment-node__invite" data-testid="segment-node-signed-out">
      <small>{t("segments.signedOut")}</small>
      <CloudLoginButton t={t} look="modal" label={t("segments.signIn")} onDone={() => void run(id)} />
    </div> : null}
    {ready ? <>
      <small data-testid="segment-node-summary">{split.items.length > 0 ? t("segmentNode.summary", { count: String(split.items.length) }) : t("segmentNode.none")}</small>
      {stale ? <small className="split-node__notice" data-testid="segment-node-stale">{t("segmentNode.stale")}</small> : null}
      {split.items.length > 0 ? <ul className="split-node__items nodrag nowheel" aria-label={t("segmentNode.resultList")} data-testid="segment-node-items">
        {split.items.map((item) => {
          // The cut-out being copied is marked on its own button; the others only wait (they are off until it is done).
          const busy = promoting && clicked === item.filename;
          return <li key={item.filename}>
            <button type="button" className={`split-node__item${item === picked ? " is-picked" : ""}${busy ? " is-busy" : ""}`} aria-pressed={item === picked} aria-busy={busy || undefined} disabled={promoting}
              title={itemLabel(t, item)} data-testid="segment-node-item" data-filename={item.filename} onClick={() => void pickItem(item.filename, () => pick(id, item.filename))}>
              <SplitThumb src={item.thumb ?? item.url} transparent />
              {item === picked ? <span className="split-node__check" aria-hidden="true"><CheckIcon size={12} /></span> : null}
              {busy ? <span className="split-node__spinner split-node__item-busy" aria-hidden="true" data-testid="segment-node-item-busy" /> : null}
              <span>{itemLabel(t, item)}</span>
            </button>
          </li>;
        })}
      </ul> : null}
      {picked ? <small data-testid="segment-node-alpha">{t("segmentNode.alphaNote")}</small> : null}
      <ReusePicksButton upstreamId={id} />
    </> : null}
    {canRun ? <div className="video-node__actions">
      <button className="btn is-primary nodrag" type="button" data-testid="segment-node-run" disabled={!source.ok} onClick={() => void run(id)}>
        {failed ? t("segments.retry") : t("segments.start")}</button>
    </div> : null}
  </div>;
});
