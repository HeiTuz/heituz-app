import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./_renderUi.ts";
import { UI_STAND_IN } from "./_uiStandIn.mjs";

/**
 * The "talk to create" screen as the stage 2 tests load it (talk-create-stage2*.test.ts): its pure decisions and its
 * components rendered to markup, with the account answers and the server stood in for.
 */

export type Settings = {
  provider: string; model: string; quality: string; size: string; format: string; moderation: string; reasoningEffort: string;
  webSearchEnabled: boolean; generationStrategy: "auto" | "manual"; variants: number; maxAutoVariants: number; parallelism: number;
};
export type Count = Pick<Settings, "generationStrategy" | "variants">;
export type Turn = { id: string; role: string; text: string; status?: string; imageIds?: string[]; createdAt?: number };
export type Image = { id: string; filename: string; url: string; prompt?: string | null; createdAt: number };
export type Payload = { selectedSessionId: string | null; currentImageId: string | null; sessions: unknown[] };
export type Call = { url: string; method: string; body: Record<string, unknown> | null };
export type Drafts = Map<string | null, string>;
export type QueueItem = {
  id: string; status: string; createdAt: number; startedAt?: number | null; finishedAt?: number | null;
  errorCode?: string | null; errorClass?: string | null; errorRawCode?: string | null; errorMessage?: string | null;
};
export type Note = { kind: "waiting"; itemId: string | null } | { kind: "stopped"; retryItemId: string | null };
export type Entry =
  | { kind: "user"; key: string; turn: Turn; note: Note | null }
  | { kind: "reply"; key: string; turns: Turn[] }
  | { kind: "failure"; key: string; item: QueueItem | null; text: string; retryItemId: string | null }
  | { kind: "progress"; key: string; itemId: string | null };
export type Progress = { status: string; startedAt?: number | null; progressStage?: string | null; jobKind?: string; variantCount?: number } | null;
export type ScreenView = { kind: "new" } | { kind: "session"; id: string };
export type SendCheck = { kind: "none" | "video" | "videoAccount" } | { kind: "many"; count: number };
export type FailureCopy = { title: string; body: string; accountAction: string | null; canRetry: boolean };
export type RequestOptions = Partial<Settings>;
export type ConfirmDeps = { ask(model: { kind: string; subject: string }): Promise<boolean>; openAccounts(): void };

export interface View {
  resolveAgentLayout(input: { width: number }): string;
  AGENT_TWO_PANE_MIN_WIDTH: number;
  UI_DEFAULTS: Settings;
  settingsForNewConversation(previous: Partial<Settings> | null | undefined): Settings;
  AGENT_COUNT_CHOICES: readonly (string | number)[];
  countChoiceOf(settings: Count): string | number;
  countChoicesFor(settings: Count): readonly (string | number)[];
  settingsPatchForCount(choice: string | number): Partial<Settings>;
  agentAccountOf(provider: string | undefined): string;
  agentModelsOf(account: string): { value: string; provider: string }[];
  accountPatch(account: string, settings: Pick<Settings, "provider">): Partial<Settings>;
  modelPatch(value: string): Partial<Settings>;
  webSearchLocked(settings: Pick<Settings, "provider">): boolean;
  webSearchOn(settings: Pick<Settings, "provider" | "webSearchEnabled">): boolean;
  ratioItemsFor(size: string): { value: string; label: string }[];
  agentAccountMissing(provider: string | undefined, oauth: unknown, grok: unknown): boolean;
  videoAccountMissing(oauth: unknown, grok: unknown): boolean;
  draftOf(drafts: Drafts, sessionId: string | null): string;
  adoptNewConversationDraft(drafts: Drafts, sessionId: string): Drafts;
  withDraftAppended(drafts: Drafts, sessionId: string | null, text: string): Drafts;
  withDraftGivenBack(drafts: Drafts, sessionId: string | null, text: string): Drafts;
  withoutTurns<T extends { turnsBySession: Record<string, Turn[]> }>(current: T, sessionId: string, turnIds: readonly string[]): T;
  pollIntervalOf(input: { conversationOpen: boolean; busy: boolean; runtimeStatus: string; bootFailed: boolean }): number | null;
  viewOf(selectedSessionId: string | null): ScreenView;
  bootTargetOf(view: ScreenView | null): { preferredId: string | null; keepNewConversation: boolean };
  viewerMayStayOpen(layout: string, hasResult: boolean): boolean;
  rowAfterRemoval(before: readonly string[], removedId: string, after: readonly string[]): string | null;
  shownSettingsOf(settings: Settings): Partial<Settings>;
  enqueueAgentTurn(sessionId: string, prompt: string, options: RequestOptions): Promise<unknown>;
  runGroupView(turns: Turn[], showToolTurns: boolean): { toolTurns: Turn[]; assistantTurns: Turn[]; isStreaming: boolean; hasError: boolean };
  findActiveQueueItem(items: QueueItem[]): { id: string } | null;
  viewedImageOf(viewedImageId: string | null, editTargetId: string | null, images: Image[]): Image | null;
  withSelectionKept(current: Payload, incoming: Payload): Payload;
  startAgentConversation(input: { title: string; settings: Settings; applyCreated(p: Payload): void; applySettings(p: Payload): void; reportError(e: unknown): void }): Promise<string | null>;
  header(title: string, newConversationDisabled?: boolean): string;
  composer(settings: Count): string;
  chat(accounts: { oauth: unknown; grok: unknown }, provider?: string): string;
  fields(settings: Partial<Settings>): string;
  /** `viewer` renders it as the full-screen viewer does: with a close button, a position and previous/next. */
  stage(image: Image | null, images: Image[], editTargetId: string | null, viewer?: boolean): string;
  positionOf(images: { id: string }[], currentId: string | null): { index: number; count: number } | null;
  neighbourOf(images: { id: string }[], currentId: string | null, step: -1 | 1): string | null;
  resultForKey(images: { id: string }[], currentId: string | null, key: string): string | null;
  SWIPE_MIN_DISTANCE: number;
  swipeStep(dx: number, dy: number): -1 | 1 | null;
  followsAfterScroll(wasFollowing: boolean, position: { scrollTop: number; scrollHeight: number; clientHeight: number }, pinnedTop: number | null): boolean;
  sessions(selectedId: string | null): string;
  buildAgentThread(turns: Turn[], queueItems: QueueItem[]): Entry[];
  resultCardLayout(count: number): string;
  progressStageKey(progress: Progress): string;
  formatElapsed(startedAt: number | null | undefined, now: number): string | null;
  CONFIRM_FROM_COUNT: number;
  requestedCountOf(text: string, settings: Count): number;
  requestSettingsOf<T extends Count>(text: string, settings: T): T;
  sendCheckFor(text: string, settings: Count, videoAccountMissing: boolean): SendCheck;
  requestOptionsOf(settings: Settings, check: SendCheck): RequestOptions;
  confirmAgentSend(check: SendCheck, deps: ConfirmDeps): Promise<boolean>;
  agentFailureCopy(item: QueueItem | null, t: (key: string) => string): FailureCopy;
  libraryItemOf(image: Image, history: { filename?: string; prompt?: string }[]): { filename?: string; prompt?: string; kind?: string };
  /** `cardActions` renders it as a screen without the result area does: a reply's result carries its buttons. */
  thread(turns: Turn[], queueItems: QueueItem[], progress?: Progress, images?: Image[], cardActions?: boolean): string;
  progressCard(progress: Progress, cancel?: boolean): string;
  failureCard(item: QueueItem | null, text: string, retry?: boolean): string;
  message(turn: Turn, note: Note | null): string;
  resultCard(images: Image[], flags?: { viewedImageId?: string; editTargetId?: string; actions?: boolean }): string;
  run(turns: Turn[]): string;
  thumb(image: Image, flags: { selected?: boolean; editTarget?: boolean }): string;
}

const ENTRY = `
  import { createElement } from "react";
  import { renderToStaticMarkup } from "react-dom/server";
  import { AgentChatHeader } from "./ui/src/components/agent/AgentChatHeader";
  import { AgentChatPane } from "./ui/src/components/agent/AgentChatPane";
  import { AgentComposer } from "./ui/src/components/agent/AgentComposer";
  import { AgentFailureCard } from "./ui/src/components/agent/AgentFailureCard";
  import { AgentMessage } from "./ui/src/components/agent/AgentMessage";
  import { AgentMessageList } from "./ui/src/components/agent/AgentMessageList";
  export { followsAfterScroll } from "./ui/src/components/agent/AgentMessageList";
  import { AgentProgressCard } from "./ui/src/components/agent/AgentProgressCard";
  import { AgentResultActions } from "./ui/src/components/agent/AgentResultActions";
  import { AgentResultCard } from "./ui/src/components/agent/AgentResultCard";
  import { AgentResultThumb } from "./ui/src/components/agent/AgentResultThumb";
  import { AgentRunGroup } from "./ui/src/components/agent/AgentRunGroup";
  import { AgentSessionList } from "./ui/src/components/agent/AgentSessionList";
  import { AgentSettingsFields } from "./ui/src/components/agent/AgentSettingsPopover";
  import { AgentStagePane } from "./ui/src/components/agent/AgentStagePane";
  import { withAgentGenerationDefaults } from "./ui/src/lib/agentGenerationSettings";
  export { AGENT_TWO_PANE_MIN_WIDTH, resolveAgentLayout } from "./ui/src/lib/agentLayout";
  export { DEFAULT_AGENT_GENERATION_SETTINGS as UI_DEFAULTS, settingsForNewConversation, shownSettingsOf } from "./ui/src/lib/agentGenerationSettings";
  export { enqueueAgentTurn } from "./ui/src/lib/agentApi";
  export { AGENT_COUNT_CHOICES, countChoiceOf, countChoicesFor, settingsPatchForCount } from "./ui/src/components/agent/agentCountChoice";
  export * from "./ui/src/components/agent/agentSettingsModel";
  export { adoptNewConversationDraft, draftOf, withDraftAppended, withDraftGivenBack } from "./ui/src/components/agent/agentComposerDraft";
  export { bootTargetOf, viewOf } from "./ui/src/components/agent/agentScreenMemory";
  export { viewerMayStayOpen } from "./ui/src/components/agent/agentResultView";
  export { rowAfterRemoval } from "./ui/src/components/agent/agentSessionFocus";
  export { pollIntervalOf } from "./ui/src/components/agent/agentWorkspaceSync";
  export { runGroupView } from "./ui/src/components/agent/agentRunGroupView";
  export { findActiveQueueItem, formatElapsed, progressStageKey } from "./ui/src/components/agent/agentRunProgress";
  export { buildAgentThread, resultCardLayout } from "./ui/src/components/agent/agentThread";
  export { SWIPE_MIN_DISTANCE, neighbourOf, positionOf, resultForKey, swipeStep } from "./ui/src/components/agent/agentResultPaging";
  export { CONFIRM_FROM_COUNT, requestedCountOf, requestOptionsOf, requestSettingsOf, sendCheckFor } from "./ui/src/components/agent/agentSendCheck";
  export { confirmAgentSend } from "./ui/src/components/agent/agentSendConfirm";
  export { agentFailureCopy } from "./ui/src/lib/agentQueueError";
  export { libraryItemOf, viewedImageOf, withoutTurns, withSelectionKept } from "./ui/src/components/agent/agentWorkspaceState";
  export { startAgentConversation } from "./ui/src/components/agent/agentConversationStart";
  const noop = () => {};
  const render = (component, props) => renderToStaticMarkup(createElement(component, props));
  export const header = (title, newConversationDisabled = false) => render(AgentChatHeader, {
    title, settingsOpen: false, newConversationDisabled, onOpenSessions: noop, onNewConversation: noop, onToggleSettings: noop,
  });
  export const composer = (settings) => render(AgentComposer, {
    draft: "", onDraftChange: noop, sendBlockedReason: null, settings, onSettingsChange: noop, onAttachFiles: noop, onSend: () => true,
  });
  export const chat = (accounts, provider = "oauth") => {
    globalThis.__talkCreateAccounts = accounts;
    return render(AgentChatPane, {
      title: "Harbour", draft: "", onDraftChange: noop, onDraftAppend: noop, sendBlockedReason: null, turns: [], queueItems: [], imagesById: {}, viewedImageId: null,
      editTargetId: null, runProgress: null,
      settings: withAgentGenerationDefaults({ provider }), onSettingsChange: noop, settingsPresentation: "popover", newConversationDisabled: false,
      onOpenSessions: noop, onNewConversation: noop, onAttachFiles: noop, onImageView: noop, resultActions: null, onSend: () => true, onCancelItem: noop, onRetryItem: noop,
    });
  };
  export const fields = (settings) => render(AgentSettingsFields, { settings: withAgentGenerationDefaults(settings), onChange: noop });
  export const stage = (image, images, editTargetId, viewer = false) => render(AgentStagePane, {
    image, images, editTargetId, onView: noop, onEditThis: noop, paged: viewer, headerAction: viewer ? createElement("button", { type: "button" }, "x") : undefined,
  });
  export const sessions = (selectedId) => render(AgentSessionList, {
    sessions: [{ id: "s1", title: "First", imageCount: 2, webSearchEnabled: true, updatedAt: Date.now() - 300000 }],
    selectedId, imagesById: {}, onSelect: noop, onRename: noop, onDelete: noop,
  });
  const byId = (images) => Object.fromEntries(images.map((item) => [item.id, item]));
  const shown = { viewedImageId: null, editTargetId: null, onImageView: noop };
  // As the workspace draws them where there is no result area: the result's row in its three-button form.
  const cardButtons = (image, isEditTarget) => createElement(AgentResultActions, { compact: true, image, isEditTarget, onEditThis: noop, onRemoved: noop });
  export const thread = (turns, queueItems, progress = null, images = [], cardActions = false) => render(AgentMessageList, {
    turns, queueItems, runProgress: progress, imagesById: byId(images), ...shown, resultActions: cardActions ? cardButtons : null, onCancelItem: noop, onRetryItem: noop,
    videoAccountMissing: false, attachReady: true, onPickExample: noop, onAttachFiles: noop,
  });
  export const progressCard = (progress, cancel = false) => render(AgentProgressCard, { progress, onCancel: cancel ? noop : undefined });
  export const failureCard = (item, text, retry = false) => render(AgentFailureCard, { item, text, onRetry: retry ? noop : undefined });
  export const message = (turn, note) => render(AgentMessage, { turn, note, imagesById: {}, ...shown, onCancelItem: noop, onRetryItem: noop });
  export const resultCard = (images, { actions = false, ...flags } = {}) => render(AgentResultCard, {
    imageIds: images.map((item) => item.id), imagesById: byId(images), ...shown, ...flags, actions: actions ? cardButtons : null,
  });
  export const run = (turns) => render(AgentRunGroup, { turns, imagesById: {}, ...shown });
  export const thumb = (image, flags) => render(AgentResultThumb, { image, onSelect: noop, ...flags });
`;

// The account answers and the server are stood in for: the screens read whatever the test last set, and every request is recorded.
// Where a result goes next (the library, the photo editor, the create screen, the trash) is the rest of the app: the row is
// rendered with those moves stood in for, so the test loads the conversation screen and nothing behind it.
export const calls: Call[] = [];
const refuse = { patch: false, create: false };
/** Which of the next requests the stand-in server refuses. */
export function refuseRequests(next: { patch?: boolean; create?: boolean }): void {
  refuse.patch = next.patch === true;
  refuse.create = next.create === true;
}
/**
 * The kit's pieces the agent screen draws, as plain elements next to the shared stand-ins (`_uiStandIn.mjs`): enough to tell what a screen puts on
 * the page (its buttons, its menu's items, its overlays) without astryx. A `MoreMenu` is one button that lists its items' ids.
 */
const AGENT_UI_STAND_IN = `
export const IconButton = ({ label, icon, className, onClick, disabled }) => h('button', { type: 'button', className, 'aria-label': label, disabled, onClick }, icon);
export const Spinner = (props) => h('span', { className: 'spinner', role: 'progressbar', 'aria-label': props['aria-label'] });
export const MoreMenu = ({ label, className, items }) => h('button', { type: 'button', className, 'aria-haspopup': 'menu', 'aria-label': label, 'data-items': items.map((item) => item.id).join(',') });
export const Heading = ({ level, children, className, id }) => h('h' + level, { className, id }, children);
export const Text = ({ children, className }) => h('p', { className }, children);
const overlay = (kind) => ({ children, label, open, isOpen }) => (open ?? isOpen ?? true) ? h('div', { 'data-overlay': kind, role: 'dialog', 'aria-label': label }, children) : null;
export const Modal = overlay('modal'), Sheet = overlay('sheet'), Drawer = overlay('drawer'), Popover = ({ content, label }) => h('div', { 'data-overlay': 'popover', role: 'dialog', 'aria-label': label }, content);
export { Switch } from './ui/src/components/ui/form/Switch';
`;
/** The settings test reads the switch as astryx draws it (an input with role switch), so the real one stays and the shared stand-in's is left out. */
const SHARED_STAND_IN = UI_STAND_IN.replace(/export const Switch = .*\n/, "");
const root = fileURLToPath(new URL("../", import.meta.url));
const standIns = [{ name: "talk-create-stand-ins", setup(b: import("esbuild").PluginBuild) {
  b.onResolve({ filter: /^(?:\.\.?\/)+ui$/ }, () => ({ path: "ui", namespace: "talk-create" }));
  b.onResolve({ filter: /hooks\/useOAuthStatus$/ }, () => ({ path: "oauth", namespace: "talk-create" }));
  b.onResolve({ filter: /hooks\/useGrokStatus$/ }, () => ({ path: "grok", namespace: "talk-create" }));
  b.onResolve({ filter: /(?:^|\/)api-core$/ }, () => ({ path: "api-core", namespace: "talk-create" }));
  b.onResolve({ filter: /\/agentResultMoves$/ }, () => ({ path: "moves", namespace: "talk-create" }));
  b.onResolve({ filter: /\/useAgentResultItem$/ }, () => ({ path: "result-item", namespace: "talk-create" }));
  b.onResolve({ filter: /hooks\/useResultActions$/ }, () => ({ path: "result-actions", namespace: "talk-create" }));
  b.onLoad({ filter: /.*/, namespace: "talk-create" }, (args) => ({ loader: "js", resolveDir: root, contents: args.path === "oauth"
    ? "export const useOAuthStatus = () => globalThis.__talkCreateAccounts?.oauth ?? null; export const OAUTH_CHANGED_EVENT = 'changed';"
    : args.path === "grok"
      ? "export const useGrokStatus = () => globalThis.__talkCreateAccounts?.grok ?? null;"
      : args.path === "ui"
        ? `${SHARED_STAND_IN}\n${AGENT_UI_STAND_IN}`
      : args.path === "moves"
        // Where a result goes next (the library, the trash) is the rest of the app: the handlers are stood in for.
        ? "export const resultHandlers = () => ({});"
        : args.path === "result-item"
          // The library's record of a result is the store's; here it is the conversation's own handle.
          ? "import { libraryItemOf } from './ui/src/components/agent/agentWorkspaceState'; export const useAgentResultItem = (image) => libraryItemOf(image, []);"
          : args.path === "result-actions"
            // The dictionary's real placement and availability, with the stores' part (holds, the open workflow) left empty and the words read from the dictionary.
            ? `import { actionsFor } from './ui/src/lib/resultActions/catalog';
               const words = (key) => globalThis.__talkCreateWords(key);
               const view = ({ def, availability }) => ({ id: def.id, icon: def.icon, label: words(def.labelKey), available: availability.ok, reason: availability.ok ? null : words(availability.reasonKey), busy: false });
               export const useResultActions = (item, surface) => {
                 const shown = actionsFor(item, { surface, held: false, workflowSessionOpen: false, canSplit: false, devUi: false });
                 return { groups: { primary: shown.primary.map(view), secondary: shown.secondary.map(view), more: shown.more.map(view) }, run: async () => {} };
               };`
            : "export const fetchApi = (url, init) => globalThis.__talkCreateFetch(url, init);" }));
} }];
(globalThis as Record<string, unknown>).__talkCreateFetch = async (url: string, init?: { method?: string; body?: string }) => {
  const method = init?.method ?? "GET";
  calls.push({ url, method, body: init?.body ? JSON.parse(init.body) : null });
  const failed = (method === "PATCH" && refuse.patch) || (method === "POST" && refuse.create);
  return { ok: !failed, status: failed ? 500 : 200, json: async () => (failed ? { error: "refused" } : { selectedSessionId: "s-new", currentImageId: null, sessions: [] }) };
};

export const ko = JSON.parse(readFileSync(new URL("../ui/src/i18n/ko.json", import.meta.url), "utf8"));
(globalThis as Record<string, unknown>).__talkCreateWords = (key: string) => key.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], ko) as string;
export const product = await loadUiModule<View>(ENTRY, standIns);
export const development = await loadUiModule<View>(ENTRY, standIns, '{"DEV":true}');

export const settings = (patch: Partial<Settings> = {}): Settings => ({ ...product.UI_DEFAULTS, ...patch });
export const image = (id: string, createdAt: number, prompt: string | null = `request ${id}`): Image => ({ id, filename: `${id}.png`, url: `/generated/${id}.png`, prompt, createdAt });
export const connected = { oauth: { status: "ready" }, grok: { status: "ready" } };
export const chatgptGone = { oauth: { status: "auth_required" }, grok: { status: "ready" } };
export const grokGone = { oauth: { status: "ready" }, grok: { status: "offline", reason: "login_required" } };
export const buttons = (html: string) => html.match(/<button\b/g)?.length ?? 0;
export const REMOVED = ["AgentSessionRail", "AgentRightSidebar", "AgentSidebarTabs", "AgentImagePane", "AgentImageSheet", "AgentModelSheet", "AgentModelSelector",
  "AgentQualityPanel", "AgentPromptLibraryPanel", "AgentQueuePanel", "AgentQueueSheet", "AgentQueueRow", "AgentRunStatusBar", "AgentStatusBadge", "AgentTopBar"];
