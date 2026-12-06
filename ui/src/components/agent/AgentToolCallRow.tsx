import { useId, useState } from "react";
import { useI18n } from "../../i18n";
import { agentToolLabelKey, formatDuration, formatToolArgPreview } from "../../lib/agentToolFormatting";
import { StatusMark, type StatusTone } from "../ui";
import { ChevronDownIcon, ChevronRightIcon } from "./AgentIcons";
import { AgentToolCallDetails } from "./AgentToolCallDetails";
import type { AgentImageHandle, AgentToolCallSummary } from "./agentTypes";

/** What a tool call's state looks like as a status: its icon and word, besides the row's own colour. */
const TONE_OF: Readonly<Record<AgentToolCallSummary["status"], StatusTone>> = { queued: "info", running: "progress", complete: "done", error: "error" };

type Props = {
  call: AgentToolCallSummary;
  imagesById: Record<string, AgentImageHandle>;
  currentImageId: string | null;
  onImageSelect: (imageId: string) => void;
};

export function AgentToolCallRow({ call, imagesById, currentImageId, onImageSelect }: Props) {
  const { t } = useI18n();
  const detailsId = useId();
  const [expanded, setExpanded] = useState(false);
  const duration = formatDuration(call.durationMs);
  const labelKey = agentToolLabelKey(call.name);
  const label = labelKey ? t(labelKey) : call.name;
  const preview = formatToolArgPreview(call.status === "error" ? call.errorMessage ?? call.inputSummary : call.inputSummary);
  const statusLabel = t(`agent.toolStatus.${call.status}`);

  return (
    <li className={`agent-tool-call-row agent-tool-call-row--${call.status}`}>
      <button
        type="button"
        className="agent-tool-call-row__toggle"
        aria-expanded={expanded}
        aria-controls={detailsId}
        aria-busy={call.status === "running" ? "true" : undefined}
        onClick={() => setExpanded((next) => !next)}
      >
        {/* The state is an icon and a word (a status mark), never the colour alone. */}
        <StatusMark className="agent-tool-call-row__status" tone={TONE_OF[call.status]} label={statusLabel} />
        <span className="agent-tool-call-row__name">{label}</span>
        {call.imageIds?.length ? <span className="agent-tool-call-row__meta">{t("agent.toolImageCount", { count: call.imageIds.length })}</span> : null}
        {duration ? <span className="agent-tool-call-row__meta agent-tool-call-row__meta--duration">{duration}</span> : null}
        {expanded ? <ChevronDownIcon size={13} /> : <ChevronRightIcon size={13} />}
        {preview ? <span className="agent-tool-call-row__preview" title={preview}>{preview}</span> : null}
      </button>
      <div id={detailsId} hidden={!expanded}>
        <AgentToolCallDetails call={call} imagesById={imagesById} currentImageId={currentImageId} onImageSelect={onImageSelect} />
      </div>
    </li>
  );
}
