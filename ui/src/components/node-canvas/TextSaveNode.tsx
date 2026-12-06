import type { NodeProps } from "@xyflow/react";
import { useI18n } from "../../i18n";
import { useAppStore, type GraphNode } from "../../store/useAppStore";
import { savedNodeText, textSaveFileName, downloadText } from "../../lib/nodeSaveText";
import { NodeSocket } from "./NodeSocket";

/** Shows the sentence of the text or MPW node linked in and saves it; a local sink that makes no request and is never planned. */
export function TextSaveNode({ id, selected }: NodeProps<GraphNode>) {
  const { t } = useI18n();
  const nodes = useAppStore(state => state.graphNodes), edges = useAppStore(state => state.graphEdges);
  const sessionTitle = useAppStore(state => state.sessions.find(session => session.id === state.activeSessionId)?.title);
  const text = savedNodeText(id, nodes, edges);
  const copy = async () => {
    const { showToast } = useAppStore.getState();
    try { await navigator.clipboard.writeText(text); showToast(t("node.textCopied")); }
    catch { showToast(t("toast.copyFailed"), true); }
  };
  return <section className={`workflow-node text-save-node${selected ? " is-selected" : ""}`} aria-label={t("node.saveText")}>
    <header>{t("node.saveText")}{text ? <small role="status">{t("node.textChars", { count: text.length })}</small> : null}</header>
    <NodeSocket id="prompt-in" label={t("node.socketPrompt")} />
    <textarea className="nodrag nowheel nokey" readOnly value={text} placeholder={t("node.textEmpty")} aria-label={t("node.textShown")} />
    <div className="text-save-node__actions">
      <button className="btn nodrag" type="button" disabled={!text} onClick={() => void copy()}>{t("node.textCopy")}</button>
      <button className="btn is-primary nodrag" type="button" disabled={!text} onClick={() => downloadText(text, textSaveFileName(sessionTitle, id))}>{t("node.textSaveFile")}</button>
    </div>
  </section>;
}
