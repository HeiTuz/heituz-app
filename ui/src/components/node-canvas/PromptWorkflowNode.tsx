import { type NodeProps } from "@xyflow/react";
import { useEffect, useRef } from "react";
import { useAppStore, type GraphNode, type ImageNodeData } from "../../store/useAppStore";
import { useMpwStore } from "../../store/mpwStore";
import { openAccountSettings } from "../../lib/settingsFocus";
import { cancelWorkflowPrompt } from "../../store/prepareWorkflowPrompt";
import { useI18n } from "../../i18n";
import { AUTH_MODEL_NAMES } from "../../lib/authModelNodes";
import { promptNodeChip } from "../../lib/runStepsModel";
import { bypassPromptNode } from "../../lib/bypassPromptNode";
import { cancelInflight } from "../../lib/api";
import { deriveParentServerNodeIds } from "../../lib/nodeGraph";
import { clearNodeRefs as clearStoredNodeRefs } from "../../lib/nodeRefStorage";
import { isTextSaveNode, mpwBatchImageCount, mpwSelfExpandingTarget } from "../../lib/workflowPrompt";
import { falNodeLabel } from "../../lib/falModelNodes";
import { MPW_SPREADS, mpwSelfExpansion, type MpwSpread } from "../../../../lib/mpw/target";
import { DirtyBadge } from "./DirtyBadge";
import { InfoTip } from "../controls/InfoTip";
import { NodeSocket } from "./NodeSocket";
import { StatusMark, StatusNote } from "../ui";
import { CharacterSheetForm } from "./CharacterSheetForm";
import { composeCharacterSheetPrompt } from "../../lib/characterSheetPrompt";
import { characterSheetHasOutfitReference } from "../../lib/characterSheetReferences";
import { isStylingNodeData } from "../../../../shared/workflow/styling";
import { StylingPanel } from "./StylingPanel";

function patchNode(id: string, patch: Partial<ImageNodeData>): void {
  const store = useAppStore.getState();
  useAppStore.setState({ graphNodes: store.graphNodes.map(node => node.id === id ? { ...node, data: { ...node.data, ...patch, workflowOutput: "", workflowOutputs: undefined, workflowOrigin: undefined, workflowError: "", workflowPhase: undefined } } : node) });
  store.scheduleGraphSave();
}

/** Re-enables a saved graph node that carries the removed mpwEnabled:false flag: deletes the key itself (never rewrites it true) and resets run state like patchNode. */
function turnMpwNodeOn(id: string): void {
  const store = useAppStore.getState();
  store.recordGraphHistory("mpw-turn-on");
  useAppStore.setState({ graphNodes: useAppStore.getState().graphNodes.map(node => {
    if (node.id !== id) return node;
    const { mpwEnabled: _off, ...rest } = node.data;
    return { ...node, data: { ...rest, workflowOutput: "", workflowOutputs: undefined, workflowOrigin: undefined, workflowError: "", workflowPhase: undefined } };
  }) });
  store.scheduleGraphSave();
}

/** Takes a switched-off node out and wires its input to where its output went, with the bookkeeping of `deleteNodeImpl`. */
function removePromptNodeKeepingFlow(id: string): void {
  const store = useAppStore.getState();
  const doomed = store.graphNodes.find(node => node.id === id);
  const next = doomed ? bypassPromptNode(store.graphNodes, store.graphEdges, id) : null;
  if (!doomed || !next) return;
  store.recordGraphHistory("remove-prompt-node");
  if (doomed.data?.pendingRequestId) void cancelInflight(doomed.data.pendingRequestId);
  clearStoredNodeRefs(store.activeSessionId, id);
  useAppStore.setState({ graphNodes: deriveParentServerNodeIds(next.nodes, next.edges), graphEdges: next.edges });
  store.scheduleGraphSave();
}

function setOutputCollapsed(id: string, collapsed: boolean): void {
  const store = useAppStore.getState();
  useAppStore.setState({ graphNodes: store.graphNodes.map(node => node.id === id ? { ...node, data: { ...node.data, outputCollapsed: collapsed || undefined } } : node) });
  store.scheduleGraphSave();
}

function setMpwSpread(id: string, spread: MpwSpread | undefined): void {
  const store = useAppStore.getState();
  store.recordGraphHistory("mpw-variation");
  useAppStore.setState({ graphNodes: useAppStore.getState().graphNodes.map(node => {
    if (node.id !== id) return node;
    const { mpwVariation: _previous, ...rest } = node.data;
    return { ...node, data: { ...rest, ...(spread ? { mpwVariation: { spread } } : {}), workflowOutput: "", workflowOutputs: undefined, workflowOrigin: undefined, workflowError: "", workflowPhase: undefined } };
  }) });
  store.scheduleGraphSave();
}

function MpwVariationControl({ id, data }: { id: string; data: ImageNodeData }) {
  const { t } = useI18n();
  // Counted in images, not nodes (U3c): one image node asked for several images is a batch to vary too.
  const images = useAppStore(s => mpwBatchImageCount(s.graphNodes, s.graphEdges, id));
  if (images < 2) return null;
  const labels: Record<MpwSpread, string> = { subtle: t("workflow.variationSubtle"), moderate: t("workflow.variationModerate"), wide: t("workflow.variationWide") };
  return <label title={t("workflow.variationHint")}>{t("workflow.variationLabel")}<select data-testid="mpw-variation" value={data.mpwVariation?.spread ?? ""}
    onChange={e => setMpwSpread(id, MPW_SPREADS.find(spread => spread === e.target.value))}>
    <option value="">{t("workflow.variationSame")}</option>
    {MPW_SPREADS.map(spread => <option key={spread} value={spread}>{labels[spread]}</option>)}
  </select></label>;
}

function MpwExpansionNotice({ id }: { id: string }) {
  const { t } = useI18n();
  const model = useAppStore(s => mpwSelfExpandingTarget(s.graphNodes, s.graphEdges, id, s.imageModel)?.model);
  if (!model) return null;
  const name = falNodeLabel(t, model);
  return <small role="note" data-testid="mpw-expansion-note">{mpwSelfExpansion(model) === "always" ? t("workflow.expansionAlways", { model: name }) : t("workflow.expansionOptional", { model: name })}</small>;
}

function MpwControls({ id, data }: { id: string; data: ImageNodeData }) {
  const { t } = useI18n();
  const defaultEngine = useMpwStore(s => s.engine);
  const models = useMpwStore(s => s.models);
  const modelOptions = useMpwStore(s => s.modelOptions);
  const connected = useMpwStore(s => s.connected);
  const refresh = useMpwStore(s => s.refresh);
  useEffect(() => { void refresh(); }, [refresh]);
  const engine = data.mpwEngine ?? defaultEngine;
  const ready = connected[engine] && modelOptions[engine].includes(data.mpwModel || models[engine]);
  const isOff = data.nodeType === "mpw" && data.mpwEnabled === false && !data.authModelNode;
  return <div className="workflow-node__controls nodrag">
    {isOff ? <p className="workflow-node__disabled nodrag">
      {t("workflow.disabledNotice")}
      <button type="button" disabled={!ready} onClick={() => turnMpwNodeOn(id)}>{t("workflow.turnOn")}</button>
      <button type="button" onClick={() => removePromptNodeKeepingFlow(id)}>{t("workflow.removeNode")}</button>
    </p> : null}
    <InfoTip label={t("workflow.aiModel")}>{t("workflow.mpwHelp")}</InfoTip>
    <label>{t("workflow.account")}<select value={data.mpwEngine ?? ""} onChange={e => patchNode(id, { mpwEngine: e.target.value === "codex" || e.target.value === "claude" || e.target.value === "grok" ? e.target.value : undefined, mpwModel: "" })}>
      <option value="">{t("workflow.inherit")} ({AUTH_MODEL_NAMES[defaultEngine]})</option>
      <option value="codex" disabled={!connected.codex}>{t("workflow.accountCodex")}</option>
      <option value="grok" disabled={!connected.grok}>{t("workflow.accountGrok")}</option>
      <option value="claude" disabled={!connected.claude}>{t("workflow.accountClaude")}{connected.claude ? "" : ` · ${t("mpw.unavailable")}`}</option>
    </select></label>
    <label>{t("workflow.reasoningModel")}<select value={data.mpwModel ?? ""} disabled={!connected[engine]} onChange={e => patchNode(id, { mpwModel: e.target.value })}>
      <option value="">{t("workflow.inherit")} ({models[engine] || "—"})</option>
      {data.mpwModel && !modelOptions[engine].includes(data.mpwModel) && <option value={data.mpwModel} disabled>{t("workflow.modelUnavailable", { model: data.mpwModel })}</option>}
      {modelOptions[engine].map(model => <option key={model} value={model}>{model}</option>)}
    </select></label>
    <MpwVariationControl id={id} data={data} />
    <MpwExpansionNotice id={id} />
    <small role="status">{connected[engine] ? t("workflow.connectedOk") : t("workflow.needsConnection")}</small>
    {!connected[engine] && <button type="button" onClick={() => openAccountSettings("connections")}>{t("workflow.connectAccount")}</button>}
  </div>;
}

/** What the last run did with this prompt node: ran it, took an earlier result, or passed the input through. Nothing before it has run. */
function MpwChip({ data }: { data: ImageNodeData }) {
  const { t } = useI18n();
  const chip = promptNodeChip(data);
  if (!chip) return null;
  // Ran: done. Took an earlier result: info. Passed the input through: stalled (nothing was done here). Each says it in its icon and its word, not in a border colour.
  return <StatusMark className="workflow-node__chip" data-chip={chip} tone={chip === "bypassed" ? "stalled" : chip === "reused" ? "info" : "done"}
    label={chip === "bypassed" ? t("workflow.chipBypassed") : chip === "reused" ? t("workflow.chipReused") : t("workflow.chipRun")} />;
}

/** The texts a writer wrote one per image (U3c): a folded list under the first, numbered like the images. */
function MpwOutputList({ outputs }: { outputs: readonly string[] | undefined }) {
  const { t } = useI18n();
  if (!outputs || outputs.length < 2) return null;
  return <details className="workflow-node__outputs nodrag">
    <summary>{t("workflow.outputsCount", { count: outputs.length })}</summary>
    <ol>{outputs.map((text, index) => <li key={index}>{text}</li>)}</ol>
  </details>;
}

export function PromptWorkflowNode({ id, data, selected }: NodeProps<GraphNode>) {
  const { t } = useI18n();
  const update = useAppStore(s => s.updateNodePrompt);
  const isMpw = data.nodeType === "mpw";
  const outfitReference = useAppStore(s => characterSheetHasOutfitReference(id, s.graphNodes, s.graphEdges));
  const composedPrompt = data.characterSheet && !isMpw
    ? composeCharacterSheetPrompt(data.characterSheet, outfitReference)
    : null;
  const lastComposedPrompt = useRef(composedPrompt);
  useEffect(() => {
    const previous = lastComposedPrompt.current;
    lastComposedPrompt.current = composedPrompt;
    if (!composedPrompt || data.prompt !== previous || data.prompt === composedPrompt) return;
    patchNode(id, { prompt: composedPrompt });
  }, [id, data.prompt, composedPrompt]);
  const feedsTextSave = useAppStore(s => isMpw && s.graphEdges.some(e => e.source === id && isTextSaveNode(s.graphNodes.find(n => n.id === e.target))));
  const folded = feedsTextSave && data.outputCollapsed === true;
  const styling = !isMpw && isStylingNodeData(data);
  const title = styling ? t("nodeStudio.commands.styling.label") : data.characterSheet ? t("nodeStudio.commands.character-sheet.label") : t("workflow.text");
  return <section className={`workflow-node${selected ? " is-selected" : ""}`} aria-label={isMpw ? "MPW" : title}>
    <header>{isMpw ? <>MPW<MpwChip data={data} /><DirtyBadge nodeId={id} /></> : title}</header>
    {isMpw ? <><NodeSocket id="prompt-in" label={t("node.socketPrompt")} /><NodeSocket id="refs-in" label={t("node.socketReferences")} media="images" /></> : null}
    {isMpw ? <MpwControls id={id} data={data} /> : styling ? <StylingPanel id={id} /> : data.characterSheet
      ? <CharacterSheetForm sheet={data.characterSheet} outfitReference={outfitReference}
        onEditStart={() => useAppStore.getState().recordGraphHistory("character-sheet")}
        onPatch={patch => patchNode(id, patch)} />
      : <textarea className="nodrag" aria-label={t("workflow.text")} maxLength={16000} value={data.prompt} onChange={e => update(id, e.target.value)} placeholder={t("workflow.inputHint")} />}
    {isMpw ? <>{feedsTextSave ? <button type="button" className="nodrag" aria-expanded={!folded} onClick={() => setOutputCollapsed(id, !folded)}>{folded ? t("workflow.outputShow") : t("workflow.outputHide")}</button> : null}
      {folded ? null : <output className="workflow-node__output" aria-live="polite" title={t("workflow.outputHint")}>{data.workflowOutput}</output>}
      {folded ? null : <MpwOutputList outputs={data.workflowOutputs} />}
      <div role="status">{data.workflowPhase ? t(`workflow.${data.workflowPhase}`) : ""}</div>
      {data.workflowError ? <StatusNote tone="error" className="workflow-node__error">{data.workflowError}</StatusNote> : null}
      {data.workflowPhase === "preparing" ? <button className="nodrag" onClick={() => cancelWorkflowPrompt(id)}>{t("workflow.cancel")}</button> : null}</> : null}
    <NodeSocket id="prompt-out" label={t("node.socketPrompt")} output />
  </section>;
}
