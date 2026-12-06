import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { STYLING_REFUSAL_CODES } from "../shared/workflow/styling.ts";

type Dictionary = Record<string, unknown>;
type CollectedTranslations = {
  keys: Set<string>;
  templateNamespaces: Set<string>;
  dynamicSignatures: Set<string>;
  unresolved: string[];
};

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const UI_SOURCE_ROOT = resolve(PROJECT_ROOT, "ui/src");
const en = readDictionary("ui/src/i18n/en.json");
const ko = readDictionary("ui/src/i18n/ko.json");
const zhHant = readDictionary("ui/src/i18n/zh-Hant.json");
const zhHans = readDictionary("ui/src/i18n/zh-Hans.json");
const dictionaries = [
  ["en", en],
  ["ko", ko],
  ["zh-Hant", zhHant],
  ["zh-Hans", zhHans],
] as const;

const LEGACY_DOTTED_ROOTS = ["assets.clearAll", "assets.clearConfirm"] as const;
const REQUIRED_KEYS = [
  "nav.home",
  "assets.clearAll",
  "assets.clearConfirm",
  "assets.testSheetsUnavailable",
  "assets.detailAria",
] as const;

// The label keys of every option list a model select can show (IMAGE_MODEL_OPTIONS, UNSUPPORTED_IMAGE_MODELS, VIDEO_MODEL_OPTIONS, REASONING_EFFORT_OPTIONS).
const IMAGE_MODEL_LABEL_KEYS: readonly string[] = [
  "settings.imageModel.gpt54Mini", "settings.imageModel.gpt54", "settings.imageModel.gpt55",
  "settings.imageModel.gpt56Sol", "settings.imageModel.gpt56Terra", "settings.imageModel.gpt56Luna",
  "settings.imageModel.gpt6Astra",
  "settings.imageModel.grokImagine",
  "settings.imageModel.nanoBanana2", "settings.imageModel.nanoBanana2Api",
  "settings.imageModel.nanoBananaPro", "settings.imageModel.gpt53CodexSpark",
  "settings.imageModel.minimaxImage01", "settings.imageModel.minimaxImage01Live",
  "settings.imageModel.naiDiffusion5Full", "settings.imageModel.naiDiffusion5Curated",
  "settings.imageModel.naiDiffusion45Full", "settings.imageModel.naiDiffusion45Curated",
  "settings.videoModel.grokImagine", "settings.videoModel.grokImagine15",
  "settings.reasoning.none", "settings.reasoning.low", "settings.reasoning.medium",
  "settings.reasoning.high", "settings.reasoning.xhigh", "settings.reasoning.max",
];

// Registry keys intentionally freeze both the source file and argument text. Candidate keys
// come from the named literal source; a new dynamic t(expr) fails until explicitly reviewed.
// No files are excluded: local non-i18n variables named `t` in InFlightList.tsx and canvas/lib
// math helpers are never CallExpression callees; every current t(...) call is translation-bound.
const DYNAMIC_T_IDENTIFIERS = new Map<string, readonly string[]>([
  // VIDEO_SOUND_INTENT_PRESETS labelKey literals in ui/src/lib/videoSoundIntent.ts.
  ["ui/src/components/SoundIntentPicker.tsx :: preset.labelKey", [
    "video.soundIntent.noMusic", "video.soundIntent.softBgm", "video.soundIntent.tenseMusic",
    "video.soundIntent.roomTone", "video.soundIntent.sfx", "video.soundIntent.noDialogue",
  ]],
  // Finite return paths in lib/comfyDisplay.ts; exact call sites stay audited.
  ["ui/src/components/GenProviderModelSelect.tsx :: comfyDisplayMessageKey(comfyDisplay, laneSnapshot)", comfyDisplayKeys()],
  ["ui/src/components/ProviderReadinessPopup.tsx :: comfyDisplayMessageKey(comfyDisplay, laneCatalog)", comfyDisplayKeys()],
  ["ui/src/components/settings/ComfyGenerationControls.tsx :: comfyDisplayMessageKey(display, snapshot)", comfyDisplayKeys()],
  ["ui/src/components/settings/ProviderStatusSelect.tsx :: comfyDisplayMessageKey(comfyDisplay, snapshot)", comfyDisplayKeys()],
  ["ui/src/hooks/useProviderAvailability.ts :: comfyDisplayMessageKey(comfyDisplay, laneCatalog)", comfyDisplayKeys()],
  // reasonKey() returns these literals in CustomSizeConfirmModal.tsx.
  ["ui/src/components/CustomSizeConfirmModal.tsx :: reasonKey(pending.reasons)", [
    "sizeConfirm.reasonRatio", "sizeConfirm.reasonPixels", "sizeConfirm.reasonMinPixels",
    "sizeConfirm.reasonMin", "sizeConfirm.reasonMax", "sizeConfirm.reasonSnap",
  ]],
  // GROK_IMAGE_MODEL_OPTIONS fullLabelKey literals in ui/src/lib/imageModels.ts.
  ["ui/src/components/GrokModelPicker.tsx :: option.fullLabelKey", [
    "settings.imageModel.grokImagine20",
    "settings.imageModel.grokImagine",
  ]],
  // RESULT_ACTIONS labelKey and availabilityFor reasonKey literals in ui/src/lib/resultActions/catalog.ts (P2c-actions).
  ["ui/src/hooks/useResultActions.ts :: def.labelKey", [
    "result.action.vary", "result.action.rerun", "result.action.restore", "result.action.edit", "result.action.editCanvas",
    "result.action.toWorkflowNew", "result.action.toWorkflowAppend", "result.action.toVideo", "result.action.addReference",
    "result.action.save", "result.action.copy", "result.action.info", "result.action.showInLibrary",
    "result.action.compare", "result.action.trash",
  ]],
  ["ui/src/hooks/useResultActions.ts :: availability.reasonKey", [
    "result.unavailable.held", "result.unavailable.noWorkflowSession",
    "result.unavailable.needsTwo", "result.unavailable.notImage",
  ]],
  // NodeCommandPalette commandText/portTypeLabel computed keys (WP 120).
  // Falls back to the descriptor's own text when the key is absent.
  ["ui/src/components/node-canvas/NodeCommandPalette.tsx :: key", [
    "nodeStudio.commands.image-generate.label", "nodeStudio.commands.image-generate.description",
    "nodeStudio.commands.text-input.label", "nodeStudio.commands.text-input.description",
    "nodeStudio.commands.mpw.label", "nodeStudio.commands.mpw.description",
    "nodeStudio.portTypes.prompt", "nodeStudio.portTypes.image", "nodeStudio.portTypes.images",
    "nodeStudio.portTypes.video", "nodeStudio.portTypes.mask", "nodeStudio.portTypes.element-refs",
    "nodeStudio.portTypes.element-notes", "nodeStudio.portTypes.settings", "nodeStudio.portTypes.any-media",
  ]],
  // NodeCommandPalette CATEGORY_LABEL_KEYS literals (line-level const map).
  ["ui/src/components/node-canvas/NodeCommandPalette.tsx :: CATEGORY_LABEL_KEYS[category]", [
    "nodeStudio.palette.categories.input", "nodeStudio.palette.categories.generate",
    "nodeStudio.palette.categories.split", "nodeStudio.palette.categories.transform",
    "nodeStudio.palette.categories.output",
  ]],
  // useNodeStudioController COMPATIBILITY_REASON_KEYS literals (line-level const map).
  ["ui/src/components/node-canvas/useNodeStudioController.ts :: COMPATIBILITY_REASON_KEYS[reason]", [
    "nodeStudio.compatibility.sameDirection", "nodeStudio.compatibility.typeMismatch",
    "nodeStudio.compatibility.cardinality", "nodeStudio.compatibility.selfEdge",
    "nodeStudio.compatibility.duplicateEdge", "nodeStudio.compatibility.unknownPort",
    "nodeStudio.compatibility.cycle", "nodeStudio.compatibility.stylingVideo",
  ]],
  // IMAGE_MODEL_OPTIONS, UNSUPPORTED_IMAGE_MODELS, VIDEO_MODEL_OPTIONS in imageModels.ts,
  // plus REASONING_EFFORT_OPTIONS in reasoning.ts.
  ["ui/src/components/ImageModelSelect.tsx :: option.fullLabelKey", IMAGE_MODEL_LABEL_KEYS],
  // The same option lists, shown by the node screen's model select for a managed lane.
  ["ui/src/components/node-canvas/ManagedNodeModel.tsx :: option.fullLabelKey", IMAGE_MODEL_LABEL_KEYS],
  // The same option lists again, resolved for the generation node's title (ui/src/lib/nodeModelLabel.ts).
  ["ui/src/lib/nodeModelLabel.ts :: option.fullLabelKey", IMAGE_MODEL_LABEL_KEYS],
  // REFUSAL_CODES in ui/src/lib/nodeErrorInfo.ts, each through errorCodes[code].toastKey in ui/src/lib/errorCodes.ts.
  ["ui/src/components/node-canvas/imageNodeStatus.ts :: refusalKey", [
    "toast.workflowInvalid", "toast.nodeHeldUncertain", "toast.nodeAlreadyRunning", "toast.nodeSkippedUpstreamFailed",
    "toast.nodeSkippedUpstreamUnknown", "toast.nodeSkippedRunBlocked", "toast.spendCapExceeded", "toast.spendEstimateUnavailable",
    "toast.creditEstimateUnavailable", "toast.creditInsufficient", "toast.planChanged", "toast.graphChangedSinceRun",
    "toast.creditQuoteExceedsEstimate", "toast.creditBetaRequired", "toast.cloudSessionRequired",
    // The styling node's refusals (STYLING_REFUSAL_CODES): the panel shows the same sentences before a run.
    ...stylingProblemKeys(),
  ]],
  // NAI_SIZES label literals in NaiControlsPanel.tsx.
  ["ui/src/components/settings/NaiControlsPanel.tsx :: size.label", ["nai.size.portrait", "nai.size.landscape", "nai.size.square"]],
  // laneLabelKeys literals in the same file — lane tags on hinted settings rows.
  ["ui/src/components/ImageModelSelect.tsx :: laneKey", [
    "settings.account.apiTitle", "settings.account.agyTitle", "provider.geminiApiCompatTitle",
    "settings.apiKeys.atlascloud.label", "settings.apiKeys.minimax.label", "settings.account.naiTitle",
  ]],
  // RAIL_ITEMS labelKey literals in NavRail.tsx.
  ["ui/src/components/NavRail.tsx :: item.labelKey", [
    "nav.home", "nav.create", "nav.node", "nav.agent", "nav.library", "nav.assetGen", "nav.photoEdit", "nav.settings",
  ]],
  // IMAGE_MODEL_OPTIONS fullLabelKey literals in ui/src/lib/imageModels.ts.
  ["ui/src/components/ProviderReadinessPopup.tsx :: imageModelOption.fullLabelKey", [
    "settings.imageModel.gpt54Mini", "settings.imageModel.gpt54", "settings.imageModel.gpt55",
    "settings.imageModel.gpt56Sol", "settings.imageModel.gpt56Terra", "settings.imageModel.gpt56Luna",
    "settings.imageModel.gpt6Astra",
    "settings.imageModel.grokImagine",
    "settings.imageModel.nanoBanana2", "settings.imageModel.nanoBanana2Api",
    "settings.imageModel.nanoBananaPro",
    "settings.imageModel.minimaxImage01", "settings.imageModel.minimaxImage01Live",
    "settings.imageModel.naiDiffusion5Full", "settings.imageModel.naiDiffusion5Curated",
    "settings.imageModel.naiDiffusion45Full", "settings.imageModel.naiDiffusion45Curated",
    ]],
  // REASONING_EFFORT_OPTIONS fullLabelKey literals in ui/src/lib/reasoning.ts.
  ["ui/src/components/ReasoningEffortSelect.tsx :: option.fullLabelKey", reasoningKeys()],
  ["ui/src/components/form/FormDetails.tsx :: option.fullLabelKey", reasoningKeys()],
  // progressStageKey() in ui/src/components/agent/agentRunProgress.ts returns exactly these literals.
  ["ui/src/components/agent/AgentProgressCard.tsx :: progressStageKey(progress)", [
    "agent.progressQueued", "agent.progressDownloading", "agent.progressGenerating", "agent.progressPlanning",
  ]],
  // CHOICES labelKey literals in AssetGenModelPicker.tsx.
  ["ui/src/components/assetgen/AssetGenModelPicker.tsx :: choice.labelKey", [
    "assetGen.modelGpt", "assetGen.modelGrok",
  ]],
  // PRESETS labelKey literals in BackgroundPresetPicker.tsx.
  ["ui/src/components/assetgen/BackgroundPresetPicker.tsx :: preset.labelKey", [
    "assetGen.bgChroma", "assetGen.bgWhite", "assetGen.bgBlack", "assetGen.bgTransparent",
  ]],
  // emptyTitle's local conditional literals in AssetsWorkspace.tsx.
  ["ui/src/components/assets/AssetsWorkspace.tsx :: emptyTitle", [
    "assets.emptyElementsTitle", "assets.emptyFolderTitle", "assets.emptySearchTitle", "assets.emptyTitle",
  ]],
  // emptyBody's local conditional literals in AssetsWorkspace.tsx.
  ["ui/src/components/assets/AssetsWorkspace.tsx :: emptyBody", [
    "assets.emptyElementsBody", "assets.emptyFolderBody", "assets.emptySearchBody", "assets.emptyBody",
  ]],
  // labelKey's two local literals in InFlightBadge.tsx.
  ["ui/src/components/composer/InFlightBadge.tsx :: labelKey", [
    "inflight.badgeClose", "inflight.badgeOpen",
  ]],
  // noticeKey's local conditional literals in GalleryStorageBar.tsx.
  ["ui/src/components/gallery/GalleryStorageBar.tsx :: noticeKey", [
    "gallery.storageFolderMissing", "gallery.storageNoticeUnknown",
  ]],
  // PROFILES labelKey literals in WorkspaceProfileSettings.tsx.
  ["ui/src/components/settings/WorkspaceProfileSettings.tsx :: item.labelKey", [
    "workspace.defaultLabel", "workspace.promptStudioLabel",
  ]],
  // toastKey literals in ui/src/lib/errorCodes.ts.
  ["ui/src/lib/errorHandler.ts :: spec.toastKey", [
    "toast.refTooLarge", "toast.refNotBase64", "toast.refEmpty",
    "toast.refLimitExceeded", "toast.generateFailed",
    "toast.minimaxModelRequiresReference",
    "toast.naiRefUnsupported", "toast.naiEditUnsupported",
    "toast.naiRateLimited", "toast.naiBadRequest", "toast.naiMaskUnsupported",
    "toast.errorClass.rateLimited", "toast.errorClass.providerTimeout",
    "toast.errorClass.networkFailure", "toast.errorClass.contentRejected",
    "toast.errorClass.capabilityUnsupported", "toast.errorClass.modelUnavailable",
    "toast.errorClass.internalState",
  ]],
  // agentFailureCopy(): the failure card's title, from the same toastKey literals.
  ["ui/src/lib/agentQueueError.ts :: spec.toastKey", errorToastKeys()],
  // toastKey's local complete/partial literals in storeGenImpl.ts.
  ["ui/src/store/storeGenImpl.ts :: toastKey", ["multimode.complete", "multimode.partial"]],
  // agentToolLabelKey() in ui/src/lib/agentToolFormatting.ts returns exactly these
  // literals (TOOL_LABEL_KEYS) or null, and null short-circuits to the raw tool name.
  ["ui/src/components/agent/AgentToolCallRow.tsx :: labelKey", [
    "agent.toolLabel.getImageContext", "agent.toolLabel.webSearch",
    "agent.toolLabel.generateImage", "agent.toolLabel.generateVideo",
    "agent.toolLabel.getGenerationErrors",
  ]],
  // Same resolver, mapped over the group's distinct tool names.
  ["ui/src/components/agent/AgentToolGroup.tsx :: key", [
    "agent.toolLabel.getImageContext", "agent.toolLabel.webSearch",
    "agent.toolLabel.generateImage", "agent.toolLabel.generateVideo",
    "agent.toolLabel.getGenerationErrors",
  ]],
]);

const ERROR_CARD_ROOTS = [
  "errorCard.unknown", "errorCard.moderationRefused", "errorCard.emptyResponse",
  "errorCard.streamParseFailed", "errorCard.imageToolNotCalled", "errorCard.webSearchOnlyResponse",
  "errorCard.imageToolFailed", "errorCard.imageToolNoResult", "errorCard.oauthImageCapabilityUnavailable",
  "errorCard.responsesStreamError", "errorCard.upstream5xx", "errorCard.authChatgptExpired",
  "errorCard.authApiKeyInvalid", "errorCard.networkFailed", "errorCard.oauthUnavailable",
  "errorCard.invalidRequest", "errorCard.apikeyDisabled", "errorCard.agyGenerationFailed",
  "errorCard.agyTimeout", "errorCard.agyProcessError", "errorCard.agyQuotaExhausted",
  "errorCard.authClass", "errorCard.billingRequired",
  "errorCard.naiApiKeyMissing", "errorCard.naiAuthFailed", "errorCard.naiSubscriptionRequired",
  "errorCard.naiUsageExhausted",
  // The four failures of a connected account (ui/src/lib/accountErrors.ts).
  "errorCard.accountLoginRequired", "errorCard.accountExpired", "errorCard.accountLimit", "errorCard.accountTemporary", "errorCard.accountAccessDenied",
  "errorCard.naiZipInvalid", "errorCard.naiResponseNotZip", "errorCard.naiImageInvalid",
  "errorCard.naiUpstreamError",
] as const;

// Toast.tsx has no static template head because cardKey precedes the literal suffix. Its finite
// roots come from errorCodes.ts; keeping these exact signatures prevents a broad template escape.
const DYNAMIC_T_TEMPLATES = new Map<string, readonly string[]>([
  ["ui/src/components/Toast.tsx :: `${cardKey}.title`",
    ERROR_CARD_ROOTS.map((root) => `${root}.title`)],
  ["ui/src/components/Toast.tsx :: `${cardKey}.body`",
    ERROR_CARD_ROOTS.map((root) => `${root}.body`)],
  ["ui/src/components/Toast.tsx :: `${row.cardKey ?? \"errorCard.unknown\"}.cta`",
    ["errorCard.moderationRefused.cta", "errorCard.emptyResponse.cta", "errorCard.streamParseFailed.cta", "errorCard.imageToolNotCalled.cta", "errorCard.webSearchOnlyResponse.cta", "errorCard.imageToolFailed.cta", "errorCard.imageToolNoResult.cta", "errorCard.oauthImageCapabilityUnavailable.cta", "errorCard.responsesStreamError.cta", "errorCard.upstream5xx.cta", "errorCard.authChatgptExpired.cta", "errorCard.authApiKeyInvalid.cta", "errorCard.networkFailed.cta", "errorCard.oauthUnavailable.cta", "errorCard.invalidRequest.cta", "errorCard.apikeyDisabled.cta", "errorCard.agyGenerationFailed.cta", "errorCard.agyTimeout.cta", "errorCard.agyProcessError.cta", "errorCard.agyQuotaExhausted.cta", "errorCard.authClass.cta", "errorCard.accountLoginRequired.cta", "errorCard.accountExpired.cta", "errorCard.accountLimit.cta", "errorCard.accountTemporary.cta", "errorCard.naiApiKeyMissing.cta", "errorCard.naiAuthFailed.cta", "errorCard.naiSubscriptionRequired.cta", "errorCard.naiZipInvalid.cta", "errorCard.naiResponseNotZip.cta", "errorCard.naiImageInvalid.cta", "errorCard.naiUpstreamError.cta"]],
  // agentFailureCopy(): the failure card in the conversation uses the create screen's card words.
  ["ui/src/lib/agentQueueError.ts :: `${spec.cardKey}.title`",
    ERROR_CARD_ROOTS.map((root) => `${root}.title`)],
  ["ui/src/lib/agentQueueError.ts :: `${spec.cardKey}.body`",
    ERROR_CARD_ROOTS.map((root) => `${root}.body`)],
  // Read only when the card's action is "reauth": the cards that send the user to the account settings.
  ["ui/src/lib/agentQueueError.ts :: `${spec.cardKey}.cta`",
    ["errorCard.authChatgptExpired.cta", "errorCard.authClass.cta", "errorCard.accountLoginRequired.cta", "errorCard.accountExpired.cta", "errorCard.accountLimit.cta", "errorCard.naiApiKeyMissing.cta", "errorCard.naiAuthFailed.cta", "errorCard.grokApiKeyMissing.cta"]],
]);

// These are genuine current source references without dictionary leaves. They remain visible and
// exact: adding the leaves makes this test fail until the entry is removed instead of hiding debt.
const KNOWN_MISSING = new Set<string>([]);

function reasoningKeys(): readonly string[] {
  return [
    "settings.reasoning.none", "settings.reasoning.low", "settings.reasoning.medium",
    "settings.reasoning.high", "settings.reasoning.xhigh", "settings.reasoning.max",
  ];
}

/** The toastKey literals of ui/src/lib/errorCodes.ts and errorClassSpecs.ts. */
function errorToastKeys(): readonly string[] {
  return [
    "toast.refTooLarge", "toast.refNotBase64", "toast.refEmpty",
    "toast.refLimitExceeded", "toast.generateFailed",
    "toast.minimaxModelRequiresReference",
    "toast.naiRefUnsupported", "toast.naiEditUnsupported",
    "toast.naiRateLimited", "toast.naiBadRequest", "toast.naiMaskUnsupported",
    "toast.errorClass.rateLimited", "toast.errorClass.providerTimeout",
    "toast.errorClass.networkFailure", "toast.errorClass.contentRejected",
    "toast.errorClass.capabilityUnsupported", "toast.errorClass.modelUnavailable",
    "toast.errorClass.internalState",
  ];
}

function stylingProblemKeys(): readonly string[] {
  return STYLING_REFUSAL_CODES.map((code) => `styling.problem.${code}`);
}

function comfyDisplayKeys(): readonly string[] {
  return [
    "comfy.display.loading", "comfy.display.refreshing", "comfy.display.loadFailed",
    "comfy.display.appAccessRequired", "comfy.display.unavailable", "comfy.display.empty",
    "comfy.statusOffline", "comfy.display.chooseWorkflow", "comfy.display.selectedMissing",
    "comfy.display.selectedOffline", "comfy.display.selectedLocked", "comfy.display.available",
  ];
}

function readDictionary(path: string): Dictionary {
  return JSON.parse(readFileSync(resolve(PROJECT_ROOT, path), "utf8")) as Dictionary;
}

function isDictionary(value: unknown): value is Dictionary {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getPath(dictionary: Dictionary, path: string): unknown {
  return path.split(".").reduce<unknown>((value, part) => {
    if (!isDictionary(value)) return undefined;
    return value[part];
  }, dictionary);
}

function flattenLeafPaths(dictionary: Dictionary, prefix = "", leaves = new Set<string>()): Set<string> {
  for (const [key, value] of Object.entries(dictionary)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (isDictionary(value)) flattenLeafPaths(value, path, leaves);
    else leaves.add(path);
  }
  return leaves;
}

function sourceFiles(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) files.push(...sourceFiles(path));
    else if (/\.tsx?$/.test(entry.name)) files.push(path);
  }
  return files.sort();
}

function sourceRelativePath(path: string): string {
  return relative(PROJECT_ROOT, path).split(sep).join("/");
}

function expressionSignature(file: string, expression: ts.Expression, sourceFile: ts.SourceFile): string {
  return `${file} :: ${expression.getText(sourceFile)}`;
}

function templateNamespace(head: string): string | null {
  const trimmed = head.endsWith(".") ? head.slice(0, -1) : head;
  if (!trimmed) return null;
  const lastDot = trimmed.lastIndexOf(".");
  return head.endsWith(".") || lastDot < 0 ? trimmed : trimmed.slice(0, lastDot);
}

function resolveTranslationExpression(
  expression: ts.Expression,
  file: string,
  sourceFile: ts.SourceFile,
  result: CollectedTranslations,
): void {
  if (ts.isStringLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression)) {
    result.keys.add(expression.text);
    return;
  }
  if (ts.isConditionalExpression(expression)) {
    resolveTranslationExpression(expression.whenTrue, file, sourceFile, result);
    resolveTranslationExpression(expression.whenFalse, file, sourceFile, result);
    return;
  }
  const signature = expressionSignature(file, expression, sourceFile);
  if (ts.isTemplateExpression(expression)) {
    const namespace = templateNamespace(expression.head.text);
    if (namespace) result.templateNamespaces.add(namespace);
    else addRegisteredKeys(signature, DYNAMIC_T_TEMPLATES, result, sourceFile, expression);
    return;
  }
  result.dynamicSignatures.add(signature);
  addRegisteredKeys(signature, DYNAMIC_T_IDENTIFIERS, result, sourceFile, expression);
}

function addRegisteredKeys(
  signature: string,
  registry: ReadonlyMap<string, readonly string[]>,
  result: CollectedTranslations,
  sourceFile: ts.SourceFile,
  expression: ts.Expression,
): void {
  const candidates = registry.get(signature);
  if (candidates) {
    for (const key of candidates) result.keys.add(key);
    return;
  }
  const line = sourceFile.getLineAndCharacterOfPosition(expression.getStart(sourceFile)).line + 1;
  result.unresolved.push(`${sourceRelativePath(sourceFile.fileName)}:${line} t(${expression.getText(sourceFile)})`);
}

function collectTranslationCalls(): CollectedTranslations {
  const result: CollectedTranslations = {
    keys: new Set(), templateNamespaces: new Set(), dynamicSignatures: new Set(), unresolved: [],
  };
  for (const filePath of sourceFiles(UI_SOURCE_ROOT)) {
    const text = readFileSync(filePath, "utf8");
    const kind = filePath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const sourceFile = ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, true, kind);
    const file = sourceRelativePath(filePath);
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "t") {
        const argument = node.arguments[0];
        if (argument) resolveTranslationExpression(argument, file, sourceFile, result);
        else result.unresolved.push(`${file}: t() has no key argument`);
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  }
  return result;
}

test("all locale dictionaries have identical leaf paths", () => {
  const expected = [...flattenLeafPaths(en)].sort();
  for (const [locale, dictionary] of dictionaries) {
    assert.deepEqual([...flattenLeafPaths(dictionary)].sort(), expected, `${locale} leaf paths`);
  }
});

test("graph save errors name the affected node or edge in all four locales", () => {
  for (const [key, variables] of [
    ["graphSaveTooLarge", ["chars", "id", "kind", "limit"]],
    ["graphSaveFieldTooLong", ["chars", "field", "id", "kind", "limit"]],
    ["graphSaveRejected", ["id", "kind"]],
  ] as const) {
    for (const [locale, dictionary] of dictionaries) {
      const message = getPath(dictionary, `toast.${key}`);
      assert.ok(typeof message === "string", `${locale}: ${key}`);
      const placeholders = new Set(Array.from(message.matchAll(/\{(\w+)\}/g), (match) => match[1]));
      assert.deepEqual([...placeholders].sort(), variables, `${locale}: ${key}`);
    }
  }
});

test("root dotted keys are exactly the frozen legacy set", () => {
  for (const [locale, dictionary] of dictionaries) {
    const dotted = Object.keys(dictionary).filter((key) => key.includes(".")).sort();
    assert.deepEqual(dotted, [...LEGACY_DOTTED_ROOTS].sort(), `${locale} dotted roots`);
  }
});

test("legacy dotted roots are shadowed by nested keys", () => {
  for (const key of LEGACY_DOTTED_ROOTS) {
    for (const [locale, dictionary] of dictionaries) {
      assert.equal(typeof getPath(dictionary, key), "string", `nested ${key} must resolve in ${locale}`);
    }
  }
});

test("new navigation and asset keys are non-empty strings", () => {
  for (const key of REQUIRED_KEYS) {
    for (const [locale, dictionary] of dictionaries) {
      const value = getPath(dictionary, key);
      assert.ok(typeof value === "string" && value.trim().length > 0, `${locale} missing ${key}`);
    }
  }
});

test("the hold dismissal dialog names the gallery as the app does: 图库/圖庫, not 资料库/資料庫 (which reads as a database)", () => {
  const texts = (dictionary: unknown): string[] => {
    const node = getPath(dictionary as Dictionary, "hold.dismiss");
    return [...flattenLeafPaths(node as Dictionary)].map((path) => String(getPath(node as Dictionary, path)));
  };
  for (const [locale, dictionary] of [["zh-Hans", zhHans], ["zh-Hant", zhHant]] as const) {
    const found = texts(dictionary);
    assert.ok(found.length > 0, `${locale} has hold.dismiss texts`);
    for (const text of found) assert.doesNotMatch(text, /资料库|資料庫/, `${locale}: ${text}`);
  }
});

test("every t() reference resolves or is an explicit known missing key", () => {
  const collected = collectTranslationCalls();
  assert.deepEqual(collected.unresolved, [], "every dynamic t(expr) needs an explicit finite resolver");
  assert.deepEqual([...collected.dynamicSignatures].sort(), [...DYNAMIC_T_IDENTIFIERS.keys()].sort());
  for (const namespace of collected.templateNamespaces) {
    assert.ok(isDictionary(getPath(en, namespace)), `en template namespace must be an object: ${namespace}`);
  }
  for (const [locale, dictionary] of dictionaries) {
    const missing = [...collected.keys].filter((key) => typeof getPath(dictionary, key) !== "string").sort();
    assert.deepEqual(missing, [...KNOWN_MISSING].sort(), `${locale}: unexpected or stale KNOWN_MISSING keys`);
  }
});
