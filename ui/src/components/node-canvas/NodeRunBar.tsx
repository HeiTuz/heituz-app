import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { Panel } from "@xyflow/react";
import { useI18n } from "../../i18n";
import { workflowText, type WorkflowKey } from "../../i18n/uiWorkflow";
import { useAppStore } from "../../store/useAppStore";
import { planForEstimate } from "../../store/storeNodeRunPlan";
import { currentConfirm, subscribeConfirm } from "../../lib/confirmQueue";
import { Button, Select } from "../ui";
import { ownRunNotice, ownRunSkips } from "../../lib/splitNodeRunGuard";
import { ownRunNoticeText, runAvailability, useConfirmedNodeBatchRun, useRunEstimate, type NodeRunPolicy, type NodeRunScope, type RunBlock, type RunEstimate } from "./useConfirmedNodeBatchRun";
import { useRunProgress } from "./useRunProgress";

const WHY: Record<RunBlock, WorkflowKey> = { noSelection: "runWhyNoSelection", tooMany: "runWhyTooMany", dirtyNeedsOne: "runWhyDirty", unrunnable: "runWhyUnrunnable" };

/**
 * "Expected for this run: your account 2 images · 6 credits". A provisional price is "from", never a ceiling. Nothing is said for what is not known;
 * the line keeps its height then, so the bar does not grow and push the graph when the answer comes in.
 */
function EstimateLine({ estimate, target }: { estimate: RunEstimate; target: string | null }) {
  const { locale } = useI18n();
  if (estimate.kind !== "estimate") return <p className="node-run-bar__estimate" aria-hidden="true">{"\u00a0"}</p>;
  const parts = [
    estimate.images > 0 ? workflowText(locale, "estimateOwn", { n: estimate.images }) : null,
    estimate.credits > 0 ? workflowText(locale, estimate.provisional ? "estimateCreditsFrom" : "estimateCredits", { n: estimate.credits }) : null,
  ].filter((part): part is string => part !== null);
  // Beside the button for the chosen nodes the line says which run it is the size of: the one the target selects.
  const text = target === null ? workflowText(locale, "estimateLine", { parts: parts.join(" · ") }) : workflowText(locale, "estimateLineFor", { target, parts: parts.join(" · ") });
  return <p className="node-run-bar__estimate" data-testid="node-run-estimate">{text}</p>;
}

interface ChoicesProps {
  readonly scope: NodeRunScope; readonly policy: NodeRunPolicy; readonly busy: boolean; readonly dirtyPossible: boolean;
  readonly onScope: (scope: NodeRunScope) => void; readonly onPolicy: (policy: NodeRunPolicy) => void;
}

/** The two choices of the bar, each with its word above or beside it: what to run, and what an earlier result may stand in for. */
function RunChoices({ scope, policy, busy, dirtyPossible, onScope, onPolicy }: ChoicesProps) {
  const { t, locale } = useI18n();
  const reuseLabel = workflowText(locale, "runReuseLabel");
  return <>
    <label className="node-run-bar__field">
      <span className="node-run-bar__label">{t("nodeRunScope.scope")}</span>
      <Select ariaLabel={t("nodeRunScope.scope")} value={scope} disabled={busy} onChange={(value) => onScope(value === "selected" ? "selected" : "all")}
        items={[{ value: "selected", label: t("nodeRunScope.selected") }, { value: "all", label: t("nodeRunScope.all") }]} />
    </label>
    <label className="node-run-bar__field">
      <span className="node-run-bar__label">{reuseLabel}</span>
      <Select ariaLabel={reuseLabel} value={policy} disabled={busy} onChange={onPolicy}
        items={[{ value: "needed", label: t("nodeRunScope.needed") }, { value: "missing-only", label: t("nodeBatch.generateMissing") },
          { value: "regenerate-all", label: t("nodeBatch.regenerateAll") }, { value: "dirty", label: t("nodeRunScope.changed"), disabled: !dirtyPossible && policy !== "dirty" }]} />
    </label>
  </>;
}

/** The run in progress: its words, the stop of a plan, the stop of a batch. */
function RunProgress({ planStatus }: { readonly planStatus: string | null }) {
  const { t } = useI18n();
  const running = useAppStore((state) => state.nodeBatchRunning);
  const stopping = useAppStore((state) => state.nodeBatchStopping);
  const cancel = useAppStore((state) => state.cancelNodeBatch);
  const nodeRunPlan = useAppStore((state) => state.nodeRunPlan);
  const cancelNodeRunPlan = useAppStore((state) => state.cancelNodeRunPlan);
  return <>
    {nodeRunPlan?.requestId ? (
      <Button variant="secondary" className="node-batch-bar__danger" onClick={() => void cancelNodeRunPlan()} disabled={nodeRunPlan.stopping} title={t("nodeRun.stopTitle")}>
        {nodeRunPlan.stopping ? t("nodeRun.stopping") : t("nodeRun.stop")}
      </Button>
    ) : null}
    {planStatus ? <span className="node-run-bar__status" role="status">{planStatus}</span> : null}
    {running ? <>
      <Button variant="secondary" onClick={cancel} disabled={stopping}>{stopping ? t("nodeBatch.stopping") : t("nodeBatch.stopRemaining")}</Button>
      <span className="node-run-bar__status" role="status">{t("nodeBatch.running")}</span>
    </> : null}
  </>;
}

/**
 * Tells the canvas how wide the bar is (`--node-run-bar-w` on the canvas), so the workflow's name at the top centre stays clear of it: the bar widens when nodes
 * are chosen (a second button) and the name's own box cannot know that. Takes it back when the bar goes.
 */
function useBarWidthOnCanvas() {
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = bar.current;
    const canvas = element?.closest<HTMLElement>(".react-flow");
    if (!element || !canvas) return;
    const write = () => canvas.style.setProperty("--node-run-bar-w", `${Math.ceil(element.getBoundingClientRect().width)}px`);
    write();
    const watch = new ResizeObserver(write);
    watch.observe(element);
    return () => { watch.disconnect(); canvas.style.removeProperty("--node-run-bar-w"); };
  }, []);
  return bar;
}

/**
 * The run bar over the canvas. It says what Run will make ("run target", "earlier results"), keeps the choice of the selection as a button of its
 * own (choosing a node never changes the run target: the target is what the person said, not what is selected), says why a run cannot start before it
 * is pressed, and states the expected size of the run it would start.
 */
export function NodeRunBar({ disabled }: { readonly disabled: boolean }) {
  const { t, locale } = useI18n();
  const [policy, setPolicy] = useState<NodeRunPolicy>("needed");
  const [scope, setScope] = useState<NodeRunScope>("all");
  const nodes = useAppStore((state) => state.graphNodes);
  const edges = useAppStore((state) => state.graphEdges);
  const selectedCount = nodes.filter((node) => node.selected).length;
  const running = useAppStore((state) => state.nodeBatchRunning);
  const nodeRunPlan = useAppStore((state) => state.nodeRunPlan);
  const run = useConfirmedNodeBatchRun();
  const confirmOpen = useSyncExternalStore(subscribeConfirm, currentConfirm, () => null);
  const progress = useRunProgress(nodeRunPlan?.requestId || null);
  const whyId = useId();
  // Before the run has an id it is being prepared and sent; the plan dialog speaks for itself while it is open.
  const planStatus = !nodeRunPlan ? null
    : !nodeRunPlan.requestId ? (confirmOpen ? null : t("nodeRun.sending"))
    : progress ? t("nodeRun.progress", { ...progress }) : t("nodeBatch.running");
  const busy = running || Boolean(nodeRunPlan);
  const main = runAvailability({ graphNodes: nodes, graphEdges: edges }, scope, policy);
  const chosen = runAvailability({ graphNodes: nodes, graphEdges: edges }, "selected", policy);
  // "Only what changed" takes one node: with several the choice is said to be impossible instead of offered.
  const dirtyPossible = runAvailability({ graphNodes: nodes, graphEdges: edges }, scope, "needed").ids.length === 1;
  // Each button that cannot be pressed says why, once per reason, where the person is looking.
  const reasons = [main, ...(selectedCount > 0 ? [chosen] : [])].flatMap((entry) => (entry.block ? [{ block: entry.block, n: entry.ids.length }] : []))
    .filter((entry, index, all) => all.findIndex((other) => other.block === entry.block) === index);
  // Chosen nodes a batch does not make (video, split, pick) say which kind has its own button, in the words the press would have toasted.
  const own = ownRunNotice(ownRunSkips(nodes.filter((node) => node.selected)), false);
  const reasonText = (block: RunBlock, n: number): string => (block === "unrunnable" && own ? ownRunNoticeText(own) : workflowText(locale, WHY[block], { n }));
  const estimate = useRunEstimate(main.ids, policy, !disabled && !busy && main.block === null && !confirmOpen, planForEstimate);
  const describedBy = reasons.length > 0 ? whyId : undefined;
  const barRef = useBarWidthOnCanvas();
  return <Panel ref={barRef} position="top-right" className="node-studio-toolbar node-run-bar">
    <div className="node-run-bar__row">
      <Button variant="primary" disabled={disabled || busy || main.block !== null} aria-describedby={describedBy} onClick={() => run(policy, scope)}>{t("nodeBatch.run")}</Button>
      {selectedCount > 0 ? <Button variant="secondary" data-testid="node-run-selected" disabled={disabled || busy || chosen.block !== null} aria-describedby={describedBy} onClick={() => run(policy, "selected")}>
        {workflowText(locale, "runSelected", { n: chosen.ids.length > 0 ? chosen.ids.length : selectedCount })}
      </Button> : null}
      <RunChoices scope={scope} policy={policy} busy={busy} dirtyPossible={dirtyPossible} onScope={setScope} onPolicy={setPolicy} />
      <RunProgress planStatus={planStatus} />
    </div>
    {reasons.length > 0 ? <ul id={whyId} className="node-run-bar__why">{reasons.map(({ block, n }) => <li key={block}>{reasonText(block, n)}</li>)}</ul> : <EstimateLine estimate={estimate} target={selectedCount > 0 ? t(scope === "selected" ? "nodeRunScope.selected" : "nodeRunScope.all") : null} />}
  </Panel>;
}
