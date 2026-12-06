import type { GraphEdge, GraphNode } from "../store/storeTypes";
import { referencePathsOf } from '../../../shared/workflow/referencePaths';
import { incomingPromptEdge, promptNodeKind } from "./workflowPrompt";
import { composePrompt } from "./promptInput";
import { isDerivedImageNode } from "./splitNodeKind";
import { laneConnectionOf } from "./subscriptionConnection";
import type { GrokStatus } from "../hooks/useGrokStatus";
import type { OAuthStatus } from "../types";
import { characterSheetOf, characterSheetIsEmpty } from "../../../shared/workflow/characterSheet";

export type SetupAccount = "chatgpt" | "grok" | "codex" | "claude";
export type AccountState = "connected" | "disconnected" | "unknown";

export interface SetupAccountSnapshot {
  generator: { chatgpt: AccountState; grok: AccountState };
  mpw: { codex: AccountState; claude: AccountState; grok: AccountState };
  defaultProvider: string;
  defaultMpwEngine: "codex" | "claude" | "grok";
}

export type SetupIssue = {
  nodeId: string;
  kind: "missingReference" | "emptyPrompt" | "emptyCharacterSheet" | "accountOffline";
  account?: SetupAccount;
  scope?: "generator" | "mpw";
};

/** Legacy template kinds that hold an input or show an output; none of them generates or signs in to anything. */
const INPUT_KINDS = new Set(["reference", "element"]);
const PASSIVE_KINDS = new Set(["result"]);

/** A media field the template stripped (`{ placeholder, unresolved: true }`, lib/nodeTemplateStore.ts) and nobody has filled in yet. */
function hasUnresolvedMedia(data: Record<string, unknown>): boolean {
  return Object.values(data).some((value) => Boolean(value) && typeof value === "object" && (value as { unresolved?: unknown }).unresolved === true);
}

/** The text a text node hands on: its own prompt with the inserted prompts, as the run composes it (workflowPrompt.ts). */
function textInput(data: Record<string, unknown>): string {
  const draft = data.workflowDraft as { insertedPrompts?: Parameters<typeof composePrompt>[1] } | undefined;
  return composePrompt(typeof data.prompt === "string" ? data.prompt : "", draft?.insertedPrompts ?? []);
}

/**
 * What a freshly opened template still needs before a run can work, node by node and in node order. Pure: it reads no store,
 * network or translation. Only a clear "disconnected" account is listed; an account nobody has read yet says nothing.
 */
export function collectTemplateSetupIssues(
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[],
  snapshot: SetupAccountSnapshot,
): SetupIssue[] {
  const issues: SetupIssue[] = [];
  const seen = new Set<string>();
  const push = (issue: SetupIssue) => {
    const key = `${issue.nodeId}|${issue.kind}|${issue.scope ?? ""}|${issue.account ?? ""}`;
    if (seen.has(key)) return;
    seen.add(key);
    issues.push(issue);
  };

  for (const node of nodes) {
    // Element-reference nodes carry their own data shape (ElementReferenceNodeData), read here as plain fields.
    const data = (node.data ?? {}) as Record<string, unknown>;
    const legacyKind = typeof data.kind === "string" ? data.kind : "";
    const kind = promptNodeKind(node);

    if (node.type === "elementReferenceNode" || data.nodeType === "element-reference") {
      if (data.characterSheetReference === "outfit" && !edges.some(edge => edge.source === node.id)) continue;
      const emptyId = typeof data.elementId !== "string" || data.elementId.trim() === "";
      if ((emptyId && !referencePathsOf(data.referencePaths)) || data.missing === true || (typeof data.refCount === "number" && data.refCount <= 0)) {
        push({ nodeId: node.id, kind: "missingReference" });
      }
      continue;
    }

    if (INPUT_KINDS.has(legacyKind)) {
      const references = Array.isArray(data.referenceImages) ? data.referenceImages : [];
      if (references.length === 0 && hasUnresolvedMedia(data)) push({ nodeId: node.id, kind: "missingReference" });
      continue;
    }

    if (kind === "text") {
      const sheet = characterSheetOf(data.characterSheet);
      if (sheet && characterSheetIsEmpty(sheet)) push({ nodeId: node.id, kind: "emptyCharacterSheet" });
      else if (textInput(data).trim() === "") push({ nodeId: node.id, kind: "emptyPrompt" });
      continue;
    }

    if (kind === "mpw") {
      // An MPW node rewrites the text linked into it; with no link the run stops (WORKFLOW_MPW_NEEDS_INPUT).
      if (!incomingPromptEdge(edges, node.id)) push({ nodeId: node.id, kind: "emptyPrompt" });
      if (data.authModelNode === true || data.mpwEnabled !== false) {
        const engine = (data.mpwEngine ?? snapshot.defaultMpwEngine) as keyof typeof snapshot.mpw;
        if (snapshot.mpw[engine] === "disconnected") push({ nodeId: node.id, kind: "accountOffline", account: engine, scope: "mpw" });
      }
      continue;
    }

    // A split node (layers, segment) and a pick node make no image from a prompt on the user's account: they run on their own button (the app's fal key, the cloud sign-in)
    // or hand on one file of an earlier result, so there is no prompt to fill and no ChatGPT or Grok account to sign in to.
    if (data.nodeType === "image-save" || data.nodeType === "text-save" || PASSIVE_KINDS.has(legacyKind) || isDerivedImageNode(node)) continue;

    // A generator without a text link runs on its own prompt (resolveWorkflowPrompt), so an empty one is an empty input.
    const ownPrompt = typeof data.prompt === "string" ? data.prompt : "";
    if (!incomingPromptEdge(edges, node.id) && ownPrompt.trim() === "") push({ nodeId: node.id, kind: "emptyPrompt" });
    // A video node always runs on the Grok account, whatever the default lane is.
    const provider = data.nodeType === "video-generate" ? "grok" : typeof data.provider === "string" && data.provider ? data.provider : snapshot.defaultProvider;
    // Only the two subscription lanes have an account to sign in to; key and credit lanes are not this list's business.
    const lane = provider === "oauth" ? "chatgpt" : provider === "grok" ? "grok" : null;
    if (lane && snapshot.generator[lane] === "disconnected") push({ nodeId: node.id, kind: "accountOffline", account: lane, scope: "generator" });
  }
  return issues;
}

export function setupAccountSnapshot(input: {
  oauth: OAuthStatus | null;
  grok: GrokStatus | null;
  mpwConnected: Record<"codex" | "claude" | "grok", boolean>;
  mpwStatusKnown: boolean;
  /** The last MPW account read failed (mpwStore.statusFailed): its all-false `connected` is no reading. */
  mpwStatusFailed: boolean;
  provider: string;
  mpwEngine: "codex" | "claude" | "grok";
}): SetupAccountSnapshot {
  const mpwUnknown = !input.mpwStatusKnown || input.mpwStatusFailed;
  const mpwState = (engine: "codex" | "claude" | "grok"): AccountState => mpwUnknown ? "unknown" : input.mpwConnected[engine] ? "connected" : "disconnected";
  return {
    generator: {
      chatgpt: laneConnectionOf("oauth", input.oauth, input.grok),
      grok: laneConnectionOf("grok", input.oauth, input.grok),
    },
    mpw: { codex: mpwState("codex"), claude: mpwState("claude"), grok: mpwState("grok") },
    defaultProvider: input.provider,
    defaultMpwEngine: input.mpwEngine,
  };
}
