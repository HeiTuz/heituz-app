import { useId, type RefObject } from "react";
import { useI18n } from "../../i18n";
import { getAgentLlmModelOption } from "../../lib/agentModelOptions";
import { OptionGroup } from "../OptionGroup";
import { IconButton, Popover, Sheet, Switch } from "../ui";
import { CloseIcon } from "./AgentIcons";
import { ACCOUNT_NAME, AGENT_ACCOUNTS, accountPatch, agentAccountOf, agentModelsOf, modelPatch, ratioItemsFor, webSearchLocked, webSearchOn } from "./agentSettingsModel";
import type { AgentGenerationSettings } from "./agentTypes";

type FieldsProps = {
  settings: AgentGenerationSettings;
  onChange: (patch: Partial<AgentGenerationSettings>) => void;
};

/** The same three steps, in the same words, as the create screen. */
const QUALITIES = ["low", "medium", "high"] as const;

/** The four settings this screen has: the account, the quality, the ratio and the web search. Shared by the popover and the phone sheet. */
export function AgentSettingsFields({ settings, onChange }: FieldsProps) {
  const { t } = useI18n();
  const account = agentAccountOf(settings.provider);
  const searchLocked = webSearchLocked(settings);
  const searchReasonId = useId();
  return (
    <div className="agent-settings__fields">
      <OptionGroup
        title={t("agent.settingsAccount")}
        items={AGENT_ACCOUNTS.map((id) => ({ value: id, label: ACCOUNT_NAME[id] }))}
        value={account}
        onChange={(next) => onChange(accountPatch(next, settings))}
      />
      <details className="agent-settings__advanced">
        <summary>{t("agent.settingsAdvanced")}</summary>
        <OptionGroup
          title={t("agent.model")}
          items={agentModelsOf(account).map((option) => ({ value: option.value, label: option.fullLabel }))}
          value={getAgentLlmModelOption(settings).value}
          onChange={(value) => onChange(modelPatch(value))}
        />
      </details>
      <OptionGroup
        title={t("agent.quality")}
        items={QUALITIES.map((value) => ({ value, label: t(`quality.${value}Label`) }))}
        value={settings.quality}
        onChange={(quality) => onChange({ quality })}
      />
      <OptionGroup
        title={t("agent.size")}
        items={ratioItemsFor(settings.size)}
        value={settings.size}
        onChange={(size) => onChange({ size })}
      />
      <Switch
        className="agent-settings__search"
        checked={webSearchOn(settings)}
        disabled={searchLocked}
        // A locked switch says why: read alone, "on, unavailable" leaves the user guessing.
        describedBy={searchLocked ? searchReasonId : undefined}
        label={t("agent.webSearch")}
        onChange={(webSearchEnabled) => onChange({ webSearchEnabled })}
      />
      {searchLocked ? <p id={searchReasonId} className="agent-settings__note">{t("agent.grokSearchAlwaysOn")}</p> : null}
      <p className="agent-settings__note">{t("agent.videoUsesGrok")}</p>
    </div>
  );
}

type Props = FieldsProps & {
  open: boolean;
  /** popover: under the header's gear, beside the conversation. sheet: from the bottom edge, where there is no room beside it. */
  presentation: "popover" | "sheet";
  /** The header's gear: the popover is placed by it. */
  anchorRef: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
};

/**
 * The settings of the conversation: an astryx popover under the gear (it closes on Escape and on a press outside and gives the focus back to the
 * gear), and on a phone a sheet from the bottom edge. Mounted only while open.
 */
export function AgentSettingsPopover({ open, presentation, settings, onChange, anchorRef, onClose }: Props) {
  const { t } = useI18n();
  if (!open) return null;
  const body = (
    <div className="agent-settings">
      <header className="agent-panel__head">
        <h2 className="agent-panel__title">{t("agent.settings")}</h2>
        <IconButton variant="ghost" label={t("agent.closeSettings")} icon={<CloseIcon size={17} />} onClick={onClose} />
      </header>
      <AgentSettingsFields settings={settings} onChange={onChange} />
    </div>
  );
  if (presentation === "sheet") return <Sheet open onClose={() => onClose()} label={t("agent.settings")} className="agent-settings-sheet">{body}</Sheet>;
  return (
    <Popover
      anchorRef={anchorRef as RefObject<HTMLElement>}
      isOpen
      onOpenChange={(next) => { if (!next) onClose(); }}
      label={t("agent.settings")}
      placement="below"
      alignment="end"
      width={340}
      padding={0}
      content={body}
    />
  );
}
