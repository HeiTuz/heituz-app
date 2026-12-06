import { useMemo } from "react";
import { Panel, useReactFlow } from "@xyflow/react";
import { useI18n } from "../../i18n";
import { applySelectedNodeIds } from "../../lib/nodeSelection";
import { promptNodeKind } from "../../lib/workflowPrompt";
import {
  collectTemplateSetupIssues,
  setupAccountSnapshot,
  type SetupAccount,
  type SetupIssue,
} from "../../lib/templateSetupIssues";
import { useAppStore } from "../../store/useAppStore";
import { useMpwStore } from "../../store/mpwStore";
import { useOAuthStatus } from "../../hooks/useOAuthStatus";
import { useGrokStatus } from "../../hooks/useGrokStatus";
import type { GraphNode } from "../../store/storeTypes";

const ACCOUNT_LABEL: Record<SetupAccount, string> = { chatgpt: "ChatGPT", grok: "Grok", codex: "Codex", claude: "Claude" };

function issueText(issue: SetupIssue, t: (key: string, vars?: Record<string, string | number>) => string): string {
  switch (issue.kind) {
    case "missingReference": return t("nodeStudio.templates.setupMissingReference");
    case "emptyPrompt": return t("nodeStudio.templates.setupEmptyPrompt");
    case "emptyCharacterSheet": return t("workflow.characterSheet.empty");
    case "accountOffline": return t("nodeStudio.templates.setupAccountOffline", { account: ACCOUNT_LABEL[issue.account ?? "chatgpt"] });
  }
}

/** Which node an entry is about: the element's own name, or the node's kind (one literal t() call per kind). */
function nodeLabel(node: GraphNode, t: (key: string) => string): string {
  if (node.data.characterSheetReference === "face") return t("workflow.characterSheet.faceReference");
  if (node.data.characterSheetReference === "outfit") return t("workflow.characterSheet.outfitReference");
  if (node.type === "elementReferenceNode" || node.data?.nodeType === "element-reference") {
    const name = (node.data as { elementName?: unknown }).elementName;
    return typeof name === "string" && name.trim() ? name : t("nodeStudio.templates.previewKind.reference");
  }
  const kind = promptNodeKind(node);
  if (kind === "text") return node.data?.characterSheet ? t("nodeStudio.commands.character-sheet.label") : t("nodeStudio.templates.previewKind.text");
  if (kind === "mpw") return t("nodeStudio.templates.previewKind.mpw");
  return t("nodeStudio.templates.previewKind.generator");
}

/**
 * Pre-flight checklist shown after a template is loaded: it names the nodes a run would stumble on
 * (empty reference, empty prompt, an account that is not connected) without blocking anything.
 * Clicking an entry selects that one node and pans the canvas to it. All inputs come from the
 * already-shared pollers and stores; nothing here opens a new network path.
 */
export function TemplateSetupPanel({ onClose }: { onClose(): void }) {
  const { t } = useI18n();
  const nodes = useAppStore((state) => state.graphNodes);
  const edges = useAppStore((state) => state.graphEdges);
  const provider = useAppStore((state) => state.provider);
  const mpwConnected = useMpwStore((state) => state.connected);
  const mpwStatusKnown = useMpwStore((state) => state.statusKnown);
  const mpwStatusFailed = useMpwStore((state) => state.statusFailed);
  const mpwEngine = useMpwStore((state) => state.engine);
  const oauth = useOAuthStatus();
  const grok = useGrokStatus();
  const { getInternalNode, getZoom, setCenter } = useReactFlow();

  const snapshot = useMemo(
    () => setupAccountSnapshot({ oauth, grok, mpwConnected, mpwStatusKnown, mpwStatusFailed, provider, mpwEngine }),
    [oauth, grok, mpwConnected, mpwStatusKnown, mpwStatusFailed, provider, mpwEngine],
  );
  const issues = useMemo(
    () => collectTemplateSetupIssues(nodes, edges, snapshot),
    [nodes, edges, snapshot],
  );

  const focusIssue = (nodeId: string) => {
    const stillThere = nodes.some((node) => node.id === nodeId);
    if (!stillThere) return;
    useAppStore.getState().setGraphNodes(applySelectedNodeIds(useAppStore.getState().graphNodes, [nodeId]));
    const internal = getInternalNode(nodeId) ?? undefined;
    if (!internal) return;
    const position = internal.internals.positionAbsolute;
    // Before React Flow has measured the node, its declared size is the best guess; with neither, the corner is centred.
    const width = internal.measured?.width ?? internal.width ?? 0;
    const height = internal.measured?.height ?? internal.height ?? 0;
    void setCenter(position.x + width / 2, position.y + height / 2, { zoom: getZoom(), duration: 180 });
  };

  return <Panel position="top-left" className="template-setup-panel">
    {/* mpw-blocked and action-btn lend the shared notice block and button shape (corners included) without a new radius. */}
    <section className="mpw-blocked" role="region" aria-labelledby="template-setup-title">
      <header>
        <h2 id="template-setup-title">{t("nodeStudio.templates.setupTitle")}</h2>
        <button type="button" className="action-btn" aria-label={t("nodeStudio.templates.setupClose")} onClick={onClose}>×</button>
      </header>
      <p>{t("nodeStudio.templates.setupHint")}</p>
      {issues.length === 0
        ? <p>{t("nodeStudio.templates.setupAllSet")}</p>
        : <ul>
          {issues.map((issue) => {
            const node = nodes.find((candidate) => candidate.id === issue.nodeId);
            const label = node ? nodeLabel(node, t) : null;
            return <li key={`${issue.nodeId}|${issue.kind}|${issue.scope ?? ""}|${issue.account ?? ""}`}>
              <button type="button" className="action-btn" onClick={() => focusIssue(issue.nodeId)}>
                {label ? <><strong>{label}</strong>{" "}</> : null}
                {issueText(issue, t)}
              </button>
            </li>;
          })}
        </ul>}
    </section>
  </Panel>;
}
