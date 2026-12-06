import { useI18n } from "../../i18n";
import { countChoiceOf, countChoicesFor, settingsPatchForCount } from "./agentCountChoice";
import type { AgentGenerationSettings } from "./agentTypes";

type Props = {
  settings: Pick<AgentGenerationSettings, "generationStrategy" | "variants">;
  onChange: (patch: Partial<AgentGenerationSettings>) => void;
};

/** How many pictures the next request makes: left to the assistant, or fixed. */
export function AgentCountChips({ settings, onChange }: Props) {
  const { t } = useI18n();
  const current = countChoiceOf(settings);
  return (
    <div className="agent-count-chips" role="group" aria-label={t("agent.variantsCount")}>
      <span className="agent-count-chips__label" aria-hidden="true">{t("agent.variantsCount")}</span>
      {countChoicesFor(settings).map((choice) => (
        <button
          key={choice}
          type="button"
          aria-pressed={choice === current}
          className={choice === current ? "is-active" : ""}
          onClick={() => { if (choice !== current) onChange(settingsPatchForCount(choice)); }}
        >
          {choice === "auto" ? t("agent.countAuto") : choice}
        </button>
      ))}
    </div>
  );
}
