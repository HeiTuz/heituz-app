import { customerResult, isManagedProvider } from "../lib/customerDisplay";
import { useImagePixelSize } from "../hooks/useImagePixelSize";
import { useMemo } from "react";
import { useI18n } from "../i18n";
import type { GenerateItem } from "../types";
import { ExecutionInfo } from "./result/ExecutionInfo";
import { ResultModalActions } from "./result/ResultModalActions";
import { IS_DEV_UI } from "../lib/devMode";
import { laneLabelOf } from "../lib/laneRows";
import { PhosphorIcon } from "./icons/PhosphorIcon";
import { Button, IconButton, Modal } from "./ui";
import "../styles/ui-dialogs.css";

type Field = {
  label: string;
  value: string;
  copyValue?: string;
  pre?: boolean;
  compact?: boolean;
};

type Section = {
  title: string;
  fields: Field[];
  compact?: boolean;
};

const PROVIDER_LABELS: Record<string, string> = {
  grok: "Grok OAuth",
  agy: "Antigravity Gemini CLI",
  "gemini-api": "Gemini API / Vertex",
  atlascloud: "Atlas Cloud API",
  minimax: "MiniMax API",
  nai: "NovelAI API",
};

function present(value: unknown): value is string | number | boolean {
  if (value == null) return false;
  if (typeof value === "string") return value.trim().length > 0;
  if (typeof value === "number") return Number.isFinite(value);
  return typeof value === "boolean";
}

function stringify(value: unknown): string | null {
  if (!present(value)) return null;
  return String(value);
}

function formatDate(ts: unknown, locale: string): string | null {
  if (typeof ts !== "number" || !Number.isFinite(ts)) return null;
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(ts));
}

function formatSize(size: string | null | undefined): string | null {
  if (!size) return null;
  return size.replace("x", "×");
}

function formatJson(value: unknown): string | null {
  if (value == null) return null;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function addField(fields: Field[], label: string, value: unknown, options: Pick<Field, "copyValue" | "pre" | "compact"> = {}) {
  const text = stringify(value);
  if (!text) return;
  fields.push({ label, value: text, ...options });
}

function addPositiveField(fields: Field[], label: string, value: unknown, options: Pick<Field, "copyValue" | "pre" | "compact"> = {}) {
  if (typeof value !== "number" || value <= 0) return;
  addField(fields, label, value, options);
}

function addJsonField(fields: Field[], label: string, value: unknown) {
  const text = formatJson(value);
  if (!text || text === "{}" || text === "[]") return;
  fields.push({ label, value: text, copyValue: text, pre: true });
}

function sequenceSummary(item: GenerateItem, t: ReturnType<typeof useI18n>["t"]): string | null {
  if (!item.sequenceId) return null;
  const parts = [
    item.sequenceIndex != null && item.sequenceTotalReturned != null
      ? `${item.sequenceIndex + 1}/${item.sequenceTotalReturned}`
      : null,
    item.sequenceTotalRequested != null ? t("polish.requested", { count: item.sequenceTotalRequested }) : null,
    item.sequenceStatus ?? null,
  ].filter(Boolean);
  return parts.length ? `${item.sequenceId} (${parts.join(", ")})` : item.sequenceId;
}

/** A layer decomposition's result: whether it is the base image or which layer, what fal named it, and the picture it was made from. */
function layerSummary(item: GenerateItem, t: ReturnType<typeof useI18n>["t"]): string | null {
  const layer = item.layer;
  if (!layer) return null;
  const role = layer.role === "base" ? t("layers.base") : t("layers.layerNumber", { index: String((item.sequenceIndex ?? layer.zIndex + 1) - 1) });
  return `${role}${layer.name ? ` · ${layer.name}` : ""} (${layer.sourceFilename})`;
}

function providerLabel(provider: string | null | undefined, t: (key: string) => string): string | null {
  if (!provider) return null;
  if (!IS_DEV_UI) return laneLabelOf(provider, t, false);
  if (provider === "oauth") return t("polish.providerOauth");
  if (provider === "api") return t("polish.providerApi");
  if (provider === "grok-api") return t("polish.providerGrokApi");
  return PROVIDER_LABELS[provider] ?? provider;
}

function normalizePrompt(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

function addDistinctPrompt(fields: Field[], seen: Set<string>, label: string, value: unknown) {
  const text = stringify(value);
  if (!text) return;
  const normalized = normalizePrompt(text);
  if (!normalized || seen.has(normalized)) return;
  seen.add(normalized);
  fields.push({ label, value: text, copyValue: text, pre: true });
}

function usageNumber(usage: GenerateItem["usage"], key: string): number | null {
  const value = usage?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function usageDetailNumber(usage: GenerateItem["usage"], parentKey: string, key: string): number | null {
  const parent = usage?.[parentKey];
  if (!parent || typeof parent !== "object" || Array.isArray(parent)) return null;
  const value = (parent as Record<string, unknown>)[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function compactFieldClass(field: Field): string {
  const classes = ["metadata-modal__row"];
  if (field.pre) classes.push("metadata-modal__row--pre");
  if (field.compact) classes.push("metadata-modal__row--compact");
  return classes.join(" ");
}

export function ResultMetadataModal({
  item: originalItem,
  onClose,
  onCopy,
}: {
  item: GenerateItem;
  onClose: () => void;
  onCopy: (value: string) => void;
}) {
  const item = customerResult(originalItem);
  const { t, locale } = useI18n();
  const pixels = useImagePixelSize(item.mediaType === "video" ? null : item.url ?? item.image);
  const rawJson = useMemo(() => JSON.stringify(item, null, 2), [item]);
  const latestContinuity = item.videoContinuity?.entries?.[item.videoContinuity.entries.length - 1] ?? null;
  const provider = providerLabel(item.provider, t);
  const summaryFacts = [
    [provider, item.model].filter(Boolean).join(" · "),
    item.size ? `${t("pixels.requested")}: ${formatSize(item.size)}` : null,
    item.mediaType !== "video" ? `${t("pixels.actual")}: ${pixels ?? t("pixels.unknown")}` : null,
    item.elapsed != null ? `${item.elapsed}s` : null,
    item.usage?.total_tokens != null ? `${item.usage.total_tokens} ${t("metadata.fields.tokens").toLowerCase()}` : null,
  ].filter((value): value is string => Boolean(value));

  const sections: Section[] = [];

  const providerFields: Field[] = [];
  addField(providerFields, t("metadata.fields.provider"), provider, { compact: true });
  addField(providerFields, t("metadata.fields.model"), item.model, { compact: true });
  addField(providerFields, t("metadata.fields.providerUrl"), item.providerUrl, {
    copyValue: item.providerUrl ?? undefined,
  });
  addField(providerFields, t("metadata.fields.requestId"), item.requestId, {
    copyValue: item.requestId ?? undefined,
  });
  if (providerFields.length) sections.push({ title: t(isManagedProvider(originalItem.provider) ? "metadata.fields.model" : "metadata.sections.provider"), fields: providerFields, compact: true });

  const settingsFields: Field[] = [];
  addField(settingsFields, t("metadata.fields.quality"), item.quality, { compact: true });
  addField(settingsFields, t("pixels.requested"), formatSize(item.size), { compact: true });
  if (item.mediaType !== "video") addField(settingsFields, t("pixels.actual"), pixels ?? t("pixels.unknown"), { compact: true });
  addField(settingsFields, t("metadata.fields.format"), item.format, { compact: true });
  addField(settingsFields, t("metadata.fields.moderation"), item.moderation, { compact: true });
  addField(settingsFields, t("metadata.fields.reasoning"), item.reasoningEffort, { compact: true });
  addField(settingsFields, t("metadata.fields.promptMode"), item.promptMode, { compact: true });
  addField(settingsFields, t("metadata.fields.kind"), item.kind, { compact: true });
  addField(settingsFields, t("metadata.fields.mediaType"), item.mediaType, { compact: true });
  if (settingsFields.length) sections.push({ title: t("metadata.sections.settings"), fields: settingsFields, compact: true });

  const usageFields: Field[] = [];
  addField(usageFields, t("metadata.fields.elapsed"), item.elapsed != null ? `${item.elapsed}s` : null, { compact: true });
  addField(usageFields, t("metadata.fields.totalTokens"), item.usage?.total_tokens, { compact: true });
  addField(usageFields, t("metadata.fields.inputTokens"), usageNumber(item.usage, "input_tokens"), { compact: true });
  addPositiveField(usageFields, t("metadata.fields.cachedTokens"), usageDetailNumber(item.usage, "input_tokens_details", "cached_tokens"), { compact: true });
  addField(usageFields, t("metadata.fields.outputTokens"), usageNumber(item.usage, "output_tokens"), { compact: true });
  addPositiveField(usageFields, t("metadata.fields.reasoningTokens"), usageDetailNumber(item.usage, "output_tokens_details", "reasoning_tokens"), { compact: true });
  addPositiveField(usageFields, t("metadata.fields.webSearchCalls"), item.webSearchCalls, { compact: true });
  if (item.usage?.grok_cost_usd_ticks != null) {
    addField(usageFields, t("metadata.fields.grokCostTicks"), item.usage.grok_cost_usd_ticks, { compact: true });
  }
  if (usageFields.length) sections.push({ title: t("metadata.sections.usage"), fields: usageFields, compact: true });

  const lineageFields: Field[] = [];
  addField(lineageFields, t("metadata.fields.filename"), item.filename, {
    copyValue: item.filename,
  });
  addField(lineageFields, t("metadata.fields.createdAt"), formatDate(item.createdAt, locale));
  addField(lineageFields, t("metadata.fields.sessionId"), item.sessionId);
  addField(lineageFields, t("metadata.fields.nodeId"), item.nodeId);
  addField(lineageFields, t("metadata.fields.parentNodeId"), item.parentNodeId);
  addField(lineageFields, t("metadata.fields.clientNodeId"), item.clientNodeId);
  addField(lineageFields, t("metadata.fields.refsCount"), item.refsCount);
  addField(lineageFields, t("metadata.fields.sequence"), sequenceSummary(item, t));
  addField(lineageFields, t("metadata.fields.layer"), layerSummary(item, t));
  if (lineageFields.length) sections.push({ title: t("metadata.sections.lineage"), fields: lineageFields });

  const videoFields: Field[] = [];
  addField(videoFields, t("metadata.fields.videoDuration"), item.video?.duration ? `${item.video.duration}s` : null);
  addField(videoFields, t("metadata.fields.videoResolution"), item.video?.resolution);
  addField(videoFields, t("metadata.fields.videoAspectRatio"), item.video?.aspectRatio);
  addField(videoFields, t("metadata.fields.videoRequestedModel"), item.video?.requestedModel);
  addField(videoFields, t("metadata.fields.videoEffectiveModel"), item.video?.effectiveModel);
  addField(videoFields, t("metadata.fields.videoModelFallback"), item.video?.modelFallback);
  addField(videoFields, t("metadata.fields.xaiVideoRequestId"), item.video?.xaiVideoRequestId, {
    copyValue: stringify(item.video?.xaiVideoRequestId) ?? undefined,
  });
  addField(videoFields, t("metadata.fields.sourceImageFilename"), item.video?.sourceImageFilename);
  if (videoFields.length) sections.push({ title: t("metadata.sections.video"), fields: videoFields });

  const continuityFields: Field[] = [];
  addField(continuityFields, t("metadata.fields.lineageId"), item.videoContinuity?.lineageId);
  addField(continuityFields, t("metadata.fields.parentFilename"), item.videoContinuity?.parentFilename);
  addField(continuityFields, t("metadata.fields.sourceFrame"), item.videoContinuity?.sourceFrame);
  addField(continuityFields, t("metadata.fields.continuityEntries"), item.videoContinuity?.entries?.length);
  addField(continuityFields, t("metadata.fields.latestContinuityPrompt"), latestContinuity?.revisedPrompt, {
    copyValue: latestContinuity?.revisedPrompt,
    pre: true,
  });
  if (continuityFields.length) sections.push({ title: t("metadata.sections.videoContinuity"), fields: continuityFields });

  const promptFields: Field[] = [];
  const seenPrompts = new Set<string>();
  addDistinctPrompt(promptFields, seenPrompts, t("metadata.fields.actualPrompt"), item.actualPrompt);
  addDistinctPrompt(promptFields, seenPrompts, t("metadata.fields.promptPrimary"), item.userPrompt ?? item.prompt);
  addDistinctPrompt(promptFields, seenPrompts, t("metadata.fields.revisedPrompt"), item.revisedPrompt);
  addDistinctPrompt(promptFields, seenPrompts, t("metadata.fields.prompt"), item.prompt);
  addDistinctPrompt(promptFields, seenPrompts, t("metadata.fields.composerPrompt"), item.composerPrompt);
  addJsonField(promptFields, t("metadata.fields.insertedPrompts"), item.composerInsertedPrompts);
  if (promptFields.length) sections.push({ title: t("metadata.sections.prompts"), fields: promptFields });

  return (
    <Modal open labelledBy="metadata-modal-title" size="xl" purpose="info" onClose={() => onClose()}>
      <div className="ui-dialog ui-dialog--tall">
        <header className="ui-dialog__head">
          <div className="metadata-modal__heading">
            <h2 id="metadata-modal-title" className="ui-dialog__title">{t("metadata.title")}</h2>
            <p className="ui-dialog__hint">{[item.mediaType ?? t("metadata.asset"), item.filename].filter(Boolean).join(" · ")}</p>
            {summaryFacts.length ? (
              <div className="metadata-modal__summary" aria-label={t("metadata.summary")}>
                {summaryFacts.map((fact) => (
                  <span key={fact}>{fact}</span>
                ))}
              </div>
            ) : null}
          </div>
          <IconButton label={t("common.close")} icon={<PhosphorIcon name="x" size={16} />} onClick={onClose} />
        </header>

        <div className="ui-dialog__body ui-dialog__body--scroll">
          {sections.map((section) => (
            <section className={section.compact ? "metadata-modal__section metadata-modal__section--compact" : "metadata-modal__section"} key={section.title}>
              <h3>{section.title}</h3>
              <dl>
                {section.fields.map((field) => (
                  <div className={compactFieldClass(field)} key={`${section.title}:${field.label}`}>
                    <dt>{field.label}</dt>
                    <dd>
                      {field.pre ? <pre>{field.value}</pre> : <span>{field.value}</span>}
                      {field.copyValue ? (
                        <Button size="sm" onClick={() => onCopy(field.copyValue!)} label={t("metadata.copyField", { label: field.label })}>{t("metadata.copy")}</Button>
                      ) : null}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}

          <ExecutionInfo item={originalItem} />

          {!isManagedProvider(originalItem.provider) && <details className="metadata-modal__raw">
            <summary>{t("metadata.rawJson")}</summary>
            <div className="metadata-modal__raw-actions">
              <Button size="sm" onClick={() => onCopy(rawJson)}>{t("metadata.copyRaw")}</Button>
            </div>
            <pre>{rawJson}</pre>
          </details>}
        </div>
        <ResultModalActions item={originalItem} onClose={onClose} />
      </div>
    </Modal>
  );
}
