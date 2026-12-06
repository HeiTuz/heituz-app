import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readSourceTree } from "./_readTree.mjs";

const root = process.cwd();

function readSource(path) {
  return readSourceTree(path);
}

// The workspace is one component and the hooks it is made of; what it does is spread over them.
function readWorkspaceSources() {
  return ["AgentWorkspace.tsx", "useAgentWorkspaceData.ts", "useAgentWorkspaceResponses.ts", "agentWorkspaceSync.ts", "useAgentSend.ts", "useAgentConversations.ts", "useAgentResultView.ts"]
    .map((name) => readSource(`ui/src/components/agent/${name}`)).join("\n");
}

describe("Agent Mode frontend shell contract", () => {
  it("keeps video 1080p contracts in sync across Agent and Video controls", () => {
    const agentTypes = readSource("ui/src/components/agent/agentTypes.ts");
    const videoTypes = readSource("ui/src/types.ts");
    const imageModels = readSource("ui/src/lib/imageModels.ts");
    const panel = readSource("ui/src/components/VideoControlsPanel.tsx");
    const persistence = readSource("ui/src/store/storePersistence.ts");

    assert.match(agentTypes, /resolution\?: "480p" \| "720p" \| "1080p"/);
    assert.match(videoTypes, /VideoResolutionUI = "480p" \| "720p" \| "1080p"/);
    assert.match(videoTypes, /"grok-imagine-video-1\.5"/);
    assert.match(imageModels, /GROK_VIDEO_MODEL_15 = "grok-imagine-video-1\.5"/);
    assert.match(imageModels, /GROK_VIDEO_MODEL_15_PREVIEW_ALIAS/);
    assert.match(imageModels, /normalizeVideoModelValue/);
    assert.match(imageModels, /supportsVideoResolutionUI/);
    assert.match(imageModels, /mode === "text-to-video" \|\| mode === "image-to-video"/);
    assert.match(panel, /value: "1080p"/);
    assert.match(panel, /canUse1080pIfModelSelected/);
    assert.match(panel, /disabled: !canUse1080pIfModelSelected/);
    assert.match(panel, /handleResolutionChange/);
    assert.match(panel, /next === "1080p"/);
    assert.match(panel, /selectVideoModel\(GROK_VIDEO_MODEL_15\)/);
    assert.match(panel, /onChange=\{handleResolutionChange\}/);
    assert.match(panel, /setResolution\("720p"\)/);
    assert.match(persistence, /normalizeVideoModelValue\(p\.model\)/);
    assert.match(persistence, /p\.resolution === "1080p"/);
  });

  it("exposes Agent mode as a default-on product gate", () => {
    const devMode = readSource("ui/src/lib/devMode.ts");
    const types = readSource("ui/src/types.ts");
    const store = readSource("ui/src/store/useAppStore.ts");
    const app = readSource("ui/src/App.tsx");
    const main = readSource("ui/src/main.tsx");
    const navRail = readSource("ui/src/components/shell/railItems.tsx");
    const railPress = readSource("ui/src/components/shell/railPress.ts");

    assert.match(devMode, /export const ENABLE_AGENT_MODE/);
    assert.match(devMode, /VITE_IMGGEN2_AGENT_MODE !== "0"/);
    assert.match(types, /"classic" \| "node" \| "agent"/);
    assert.match(store, /raw === "agent"/);
    assert.match(store, /m === "agent" && !ENABLE_AGENT_MODE/);
    assert.match(app, /if \(ENABLE_AGENT_MODE.*\) loadSessions\(\);/);
    assert.match(store, /return "classic";/);  // a stored mode this build does not offer falls back to the create screen
    assert.match(store, /return isPhoneViewport\(\) \? "styles" : "home";/);  // nothing stored: a first run opens on home (styles on a phone)
    assert.match(main, /canonicalizeLocalhostOrigin/);
    assert.match(main, /window\.location\.hostname !== "localhost"/);
    assert.match(main, /next\.hostname = "127\.0\.0\.1"/);
    assert.match(main, /window\.location\.replace/);
    assert.match(navRail, /\{ id: "agent", mode: "agent", icon: IconAgent, labelKey: "nav\.agent", enabled: ENABLE_AGENT_MODE, section: "create" \}/);
    assert.match(railPress, /railNavigate\(item\.mode\)/);
  });

  it("mounts a lazy Agent workspace instead of Classic or Node surfaces", () => {
    const app = readSource("ui/src/App.tsx");
    const nodeSidebarPanels = readSource("ui/src/components/node-canvas/NodeStudioSidebarPanels.tsx");
    const workspace = readSource("ui/src/components/agent/AgentWorkspace.tsx");
    const css = readSource("ui/src/styles/agent-workspace.css");

    assert.match(app, /LazyAgentWorkspace/);
    assert.match(app, /uiMode === "agent" \?/);
    assert.match(app, /screenLayoutOf\(uiMode, settingsOpen, isMobile\)/);
    assert.doesNotMatch(workspace, /<AgentSessionSidebar/);
    // The screen is the conversation and its results: the result area beside it, or a viewer where there is no room.
    assert.match(workspace, /<AgentChatPane/);
    assert.match(workspace, /layoutMode === "two-pane" \? <AgentStagePane/);
    assert.match(workspace, /layoutMode === "single-pane" \? <AgentResultViewer/);
    assert.match(nodeSidebarPanels, /<SidebarChrome \/>/);
    assert.match(css, /\.app\[data-ui-mode="agent"\]/);
    assert.doesNotMatch(css, /\.app\[data-ui-mode="agent"\] > \.sidebar/, "the old sidebar column is not mounted, so nothing hides it");
  });

  it("keeps what is tucked away as dialogs of the app's own kit", () => {
    // Which layout a window gets is run in tests/talk-create-stage2.test.ts. The conversation list, the settings and the
    // result viewer open over the screen on the kit's overlays (components/ui), which name themselves and declare the dialog role.
    const viewer = readSource("ui/src/components/agent/AgentResultViewer.tsx");
    assert.match(viewer, /<Modal open=\{open\} label=\{t\("agent\.resultPane"\)\}/);
    const drawer = readSource("ui/src/components/agent/AgentSessionDrawer.tsx");
    assert.match(drawer, /<Sheet open onClose=\{\(\) => onClose\(\)\} label=\{t\("agent\.sessions"\)\}/);
    assert.match(drawer, /<Drawer isOpen onOpenChange=\{[\s\S]*?\} label=\{t\("agent\.sessions"\)\} side="start"/);
    const settings = readSource("ui/src/components/agent/AgentSettingsPopover.tsx");
    assert.match(settings, /<Sheet open onClose=\{\(\) => onClose\(\)\} label=\{t\("agent\.settings"\)\}/);
    assert.match(settings, /<Popover[\s\S]*?label=\{t\("agent\.settings"\)\}/);
    for (const [name, source] of [["AgentResultViewer", viewer], ["AgentSessionDrawer", drawer], ["AgentSettingsPopover", settings]] as const) {
      assert.doesNotMatch(source, /aria-modal|useAgentDialogFocus/, `${name} has no dialog markup of its own`);
    }
  });

  it("wires Agent workspace to server-backed runtime APIs and image handles", () => {
    const api = readSource("ui/src/lib/agentApi.ts");
    const workspace = readWorkspaceSources();
    const send = readSource("ui/src/components/agent/useAgentSend.ts");
    const attachFiles = readSource("ui/src/components/agent/agentAttachFiles.ts");
    const composer = readSource("ui/src/components/agent/AgentComposer.tsx");
    const message = readSource("ui/src/components/agent/AgentMessage.tsx");
    const ko = readSource("ui/src/i18n/ko.json");
    const en = readSource("ui/src/i18n/en.json");

    assert.match(api, /\/api\/agent\/sessions/);
    assert.match(api, /\/queue/);
    // Requests go through the queue only: the direct /turns and /compact calls had no caller and were removed.
    assert.doesNotMatch(api, /sendAgentTurn|compactAgentSession/);
    assert.match(api, /currentImageId\?: string/);
    assert.match(api, /currentImage\?: AgentImageHandle \| null/);
    assert.match(api, /imageHandleFromCurrent/);
    assert.match(api, /enqueueAgentTurn/);
    assert.match(api, /cancelAgentQueueItem/);
    assert.match(api, /retryAgentQueueItem/);
    assert.doesNotMatch(api, /createAgentWorkspaceSeed/);
    assert.doesNotMatch(api, /base64/i);
    assert.match(workspace, /getAgentWorkspace/);
    assert.match(workspace, /enqueueAgentTurn/);
    assert.match(workspace, /importLocalImageToHistory/);
    assert.match(workspace, /attachAgentImageFiles/);
    assert.match(attachFiles, /imageHandleFromCurrent\(item\)/);
    assert.match(attachFiles, /updateAgentSession\(sessionId, \{ currentImage \}\)/);
    assert.match(workspace, /imageIdsBySession/);
    assert.match(workspace, /queueBySession/);
    assert.match(workspace, /runSummaryBySession/);
    // Web search is a setting now; the composer carries the count chips instead.
    assert.doesNotMatch(composer, /onWebSearchChange/);
    assert.match(composer, /<AgentCountChips settings=\{settings\} onChange=\{onSettingsChange\} \/>/);
    assert.match(composer, /onAttachFiles/);
    assert.match(composer, /type="file"/);
    assert.match(composer, /accept="image\/png,image\/jpeg,image\/webp"/);
    assert.match(composer, /fileInputRef\.current\?\.click\(\)/);
    assert.match(composer, /onPaste=\{handlePaste\}/);
    assert.match(composer, /onSend/);
    // Enter sends: the textarea hands its key presses to the send-key rule.
    assert.match(composer, /onKeyDown=\{handleKeyDown\}/);
    assert.match(composer, /if \(sendOnComposerKey\(pressed, touchKeyboard, submit\)\) event\.preventDefault\(\)/);
    // An example card fills the composer and never sends: a click must not spend the user's quota.
    const chat = readSource("ui/src/components/agent/AgentChatPane.tsx");
    const pickExample = chat.match(/const pickExample = \(text: string\) => \{[\s\S]*?\n {2}\};/)?.[0] ?? "";
    // The text is added to the conversation on screen when it arrives (run in tests/talk-create-stage2-flows.test.ts).
    assert.match(pickExample, /onDraftAppend\(text\)/);
    assert.doesNotMatch(pickExample, /onSend/);
    const firstRun = readSource("ui/src/components/agent/AgentFirstRun.tsx");
    assert.doesNotMatch(firstRun, /onSend/);
    // The photo example's sentence waits for the photo to be on the conversation.
    assert.match(firstRun, /onAttachFiles\(\[file\]\)\.then\(\(attached\) => \{\s*if \(attached\) onPickExample\(t\("agent\.firstRun\.photoPrompt"\)\);/);
    // The first request names the conversation once the server has taken it, with the selection captured at send time.
    assert.match(workspace, /namesConversation: shouldNameConversation\(shown\.turns, /);
    assert.match(send, /enqueue\(data\.selectedSessionId, text, options, namesConversation, true\)/);
    // A conversation that this request created has no name of its own yet. Its answers select it only if the user
    // stayed on it while it was being created.
    assert.match(send, /enqueue\(sessionId, text, options, true, sentAt === data\.sessionSelectionSeq\.current\)/);
    assert.match(send, /const applyRename = data\.applyMutationWorkspace\(new Set\(\), selects\);[\s\S]*?beginGeneration\(\)/);
    assert.match(send, /applyResponse\(payload\.workspace\);[\s\S]*?if \(nameFromRequest\) void updateAgentSession\(sessionId, \{ title: conversationTitleFromRequest\(text\) \}\)\.then\(applyRename\)/);
    assert.match(message, /imageIds/);
    assert.match(ko, /"agent"/);
    assert.match(en, /"agent"/);
  });

  it("shows durable run progress in the conversation while Agent generation is in flight", () => {
    const workspace = readWorkspaceSources();
    const localTurns = readSource("ui/src/components/agent/agentLocalTurns.ts");
    const runProgress = readSource("ui/src/components/agent/agentRunProgress.ts");
    const chat = readSource("ui/src/components/agent/AgentChatPane.tsx");
    const list = readSource("ui/src/components/agent/AgentMessageList.tsx");
    const runGroup = readSource("ui/src/components/agent/AgentRunGroup.tsx");
    const cardsCss = readSource("ui/src/styles/agent-cards.css");
    const panelCss = readSource("ui/src/styles/agent-workspace-panels.css");
    const ko = readSource("ui/src/i18n/ko.json");
    const en = readSource("ui/src/i18n/en.json");

    assert.match(localTurns, /LOCAL_TURN_PREFIX/);
    assert.match(localTurns, /localUserTurn/);
    assert.match(localTurns, /localPendingTurn/);
    assert.match(localTurns, /status: "streaming"/);
    assert.match(workspace, /deriveAgentRunProgress/);
    assert.match(workspace, /localPendingCount/);
    assert.match(workspace, /turns\.filter\(\(turn\) => !isLocalPendingTurn\(turn\)\)/);
    assert.match(workspace, /mergeWorkspaceWithLocalTurns/);
    // A send that never reached the server leaves no turn behind (run in tests/talk-create-stage2-flows.test.ts).
    assert.match(workspace, /withoutTurns\(current, sessionId, \[userTurn\.id, pendingTurn\.id\]\)/);
    assert.match(workspace, /appendTurns\(current, sessionId, \[userTurn, pendingTurn\]\)/);
    assert.match(workspace, /isBusy\(current\.runSummaryBySession\[sessionId\]\?\.status\)\) continue/);
    assert.match(workspace, /payload\.workspace/);
    assert.match(workspace, /t\("agent\.pending"\)/);
    assert.match(chat, /runProgress: AgentRunProgress \| null/);
    // The row beside the composer is gone with the queue surfaces: progress, stop and the failed run's recovery
    // (UX-STATE-01) are cards inside the conversation, built from the turns and the queue together. What they show
    // for each state of a request is run in tests/talk-create-stage2-cards.test.ts.
    assert.equal(existsSync(join(root, "ui/src/components/agent/AgentRunStatusBar.tsx")), false);
    assert.doesNotMatch(chat, /AgentRunStatusBar|onRetryRun|onCancelRun/);
    assert.match(chat, /queueItems=\{queueItems\}/);
    assert.match(list, /buildAgentThread\(turns, queueItems\)/);
    assert.match(list, /<AgentProgressCard progress=\{runProgress\}/);
    assert.match(list, /<AgentFailureCard/);
    assert.match(runProgress, /turn\.role === "tool"/);
    // The transcript is append-only: role="log" is implicitly polite and
    // non-atomic, so streamed appends are announced without re-reading the
    // whole thread. See tests/agent-mode-streaming-a11y-contract.test.ts.
    assert.match(list, /role="log"/);
    assert.match(list, /kind: "reply"/);
    assert.match(list, /turn\.role === "user"/);
    assert.match(list, /<AgentRunGroup/);
    assert.match(runGroup, /agent-message--assistant-run/);
    assert.match(runGroup, /aria-busy={isStreaming \? "true" : undefined}/);
    assert.match(runGroup, /agent-run__header-tool/);
    assert.match(runGroup, /<AgentToolGroup/);
    assert.match(runGroup, /agent-run__steps/);
    assert.match(runGroup, /agent-run__step/);
    // A reply says it is in progress (or failed) with a status mark, and draws only the error's line.
    assert.match(runGroup, /<StatusMark tone="progress" \/>/);
    assert.match(runGroup, /<StatusMark tone="error" label=\{roleLabel\} \/>/);
    assert.match(panelCss, /\.agent-message\.is-error/);
    assert.match(panelCss, /\.agent-message--assistant-run/);
    assert.match(panelCss, /\.agent-run__header-tool/);
    assert.match(panelCss, /\.agent-run__steps/);
    assert.match(panelCss, /\.agent-run__step\.is-streaming \.agent-run__step-marker/);
    assert.match(cardsCss, /\.agent-progress-card/);
    assert.match(panelCss, /prefers-reduced-motion: reduce/);
    assert.match(panelCss, /@keyframes agent-spin/);
    // The progress card is a progress status with a turning ring, which has no live region of its own.
    const progressCard = readSource("ui/src/components/agent/AgentProgressCard.tsx");
    assert.match(progressCard, /<StatusNote tone="progress" live="off"/);
    assert.match(progressCard, /<Spinner size="sm"/);
    assert.match(en, /"pending": "Generating response\.\.\."/);
    assert.match(ko, /"pending": "응답을 생성하는 중\.\.\."/);
    assert.match(workspace, /isLocalPendingTurn/);
    assert.match(workspace, /new Set\(\[userTurn\.id\]\)/);
    // A poll's answer is merged with the local optimistic turns, never put in their place.
    assert.match(workspace, /applyMerged\(loaded, new Set\(\), moved\)/);
    assert.match(workspace, /mergeWorkspaceWithLocalTurns\(current, normalized, settledLocalIds\)/);
  });

  it("collapses Agent tool turns behind accessible summary controls", () => {
    const runGroup = readSource("ui/src/components/agent/AgentRunGroup.tsx");
    const group = readSource("ui/src/components/agent/AgentToolGroup.tsx");
    const row = readSource("ui/src/components/agent/AgentToolCallRow.tsx");
    const icons = readSource("ui/src/components/agent/AgentIcons.tsx");
    const panelCss = readSource("ui/src/styles/agent-workspace-panels.css");
    const sidebarCss = readSource("ui/src/styles/agent-tool-calls.css");
    const ko = readSource("ui/src/i18n/ko.json");
    const en = readSource("ui/src/i18n/en.json");

    const messageList = readSource("ui/src/components/agent/AgentMessageList.tsx");
    assert.match(messageList, /kind: "reply"/);
    assert.match(runGroup, /turn\.role === "tool"/);
    assert.match(runGroup, /agent-run__header-tool/);
    assert.match(runGroup, /AgentToolGroup/);
    assert.doesNotMatch(runGroup, /agent-run__tools/);
    assert.match(group, /useState\(false\)/);
    assert.match(group, /agent-message__tool-toggle/);
    assert.match(group, /agent-message__tool-summary-line/);
    assert.match(group, /aria-expanded={expanded}/);
    assert.match(group, /aria-controls={detailsId}/);
    assert.match(group, /agent-message__tool-details/);
    assert.match(group, /hidden={!expanded}/);
    assert.doesNotMatch(group, /setExpanded\(true\)/);
    assert.match(group, /AgentToolCallRow/);
    assert.match(row, /agent-tool-call-row__toggle/);
    assert.match(row, /AgentToolCallDetails/);
    assert.match(icons, /ChevronRightIcon/);
    assert.match(icons, /ChevronDownIcon/);
    assert.match(panelCss, /\.agent-run__header-tool/);
    assert.match(panelCss, /\.agent-message__tool-toggle/);
    assert.match(panelCss, /\.agent-message__tool-summary-line/);
    assert.match(panelCss, /\.agent-message__tool-details\[hidden\]/);
    assert.match(panelCss, /\.agent-message__tool-thumbs/);
    assert.match(sidebarCss, /\.agent-tool-call-row__toggle/);
    assert.match(en, /"toolExpand": "Show tool details"/);
    assert.match(ko, /"toolExpand": "도구 상세 펼치기"/);
  });

  it("a pressed result is looked at; only 'edit this picture' changes what the assistant edits", () => {
    const workspace = readSource("ui/src/components/agent/AgentWorkspace.tsx");
    const stage = readSource("ui/src/components/agent/AgentStagePane.tsx");
    const group = readSource("ui/src/components/agent/AgentToolGroup.tsx");
    const thumb = readSource("ui/src/components/agent/AgentResultThumb.tsx");
    const panelCss = readSource("ui/src/styles/agent-workspace-panels.css");

    // Looking is local to the screen: no request, and it does not go through "edit this picture" either. (What the
    // result area then shows is run in tests/talk-create-stage2-screens.test.ts; that a pressed thumbnail sends nothing
    // is run in ui/e2e/studio-agent-panels.spec.ts.)
    const view = readSource("ui/src/components/agent/useAgentResultView.ts");
    const viewImage = view.match(/const viewImage = \(imageId: string\) => \{[\s\S]*?\n {2}\};/)?.[0] ?? "";
    assert.match(viewImage, /setViewed\(/);
    assert.doesNotMatch(viewImage, /updateAgentSession|currentImageId|setEditTarget/);
    assert.match(workspace, /onImageView=\{view\.viewImage\}/);
    const setEditTarget = view.match(/const setEditTarget = \(imageId: string\) => \{[\s\S]*?\n {2}\};/)?.[0] ?? "";
    assert.match(setEditTarget, /updateAgentSession\(sessionId, \{ currentImageId: imageId \}\)/);
    assert.equal(view.match(/updateAgentSession\(/g)?.length, 1, "one request in the whole of looking and picking: the pick");
    assert.match(workspace, /onEditThis: view\.setEditTarget/);
    assert.match(workspace, /imageIdsBySession\[selectedSessionId\]/);
    // The filmstrip moves the look with the keys and keeps the result on screen in view. Which key goes where is run in
    // tests/talk-create-stage2-phone.test.ts; here, only that the preview and the filmstrip both listen beside the
    // conversation, and that the viewer listens as a whole (wherever the focus stands in it).
    assert.match(stage, /useAgentResultPaging\(images, image\?\.id \?\? null, onView\)/);
    assert.equal(stage.match(/onKeyDown=\{partKeys\}/g)?.length, 2);
    assert.match(stage, /<section ref=\{sectionRef\}[^>]*onKeyDown=\{viewerKeys\}/);
    assert.match(stage, /scrollIntoView/);
    assert.match(group, /agent-message__tool-summary/);
    const groupRaw = readFileSync(join(root, "ui/src/components/agent/AgentToolGroup.tsx"), "utf8");
    assert.doesNotMatch(groupRaw, /agent-message__tool-toggle[\s\S]*AgentResultThumb[\s\S]*<\/button>/);
    assert.match(thumb, /forwardRef/);
    assert.match(thumb, /aria-current=\{selected \? "true" : undefined\}/);
    assert.match(panelCss, /\.agent-result-thumb/);
  });
});
