import { useRef } from "react";
import { useI18n } from "../../i18n";
import { agentText } from "../../i18n/uiAgent";
import { PageHeader } from "../shell/PageHeader";

type ExampleId = "draw" | "photo" | "many" | "video";

/** photo opens the file picker first: its sentence only makes sense once a picture is attached. */
const EXAMPLES: readonly ExampleId[] = ["draw", "photo", "many", "video"];

type Props = {
  /** No Grok account is connected, and video only runs on Grok. */
  videoAccountMissing: boolean;
  /** The conversation can take an attachment. Until then the photo example waits, or its sentence would arrive without its photo. */
  attachReady: boolean;
  /** No request can be sent (the account is not connected), so no example can be picked. */
  locked?: boolean;
  /** Fills the composer. Sending stays the user's own step. */
  onPickExample: (text: string) => void;
  /** Resolves to whether the picture is now on this conversation. */
  onAttachFiles: (files: File[]) => Promise<boolean>;
};

export function AgentFirstRun({ videoAccountMissing, attachReady, locked = false, onPickExample, onAttachFiles }: Props) {
  const { t, locale } = useI18n();
  const photoInputRef = useRef<HTMLInputElement>(null);

  const pick = (id: ExampleId) => {
    if (id === "photo") photoInputRef.current?.click();
    else onPickExample(t(`agent.firstRun.${id}Prompt`));
  };

  return (
    <section className="agent-first-run">
      {/* The screen's name is the rail's, with one line on what it does. */}
      <PageHeader className="agent-first-run__header" title={t("nav.agent")} description={agentText(locale, "emptySubtitle")} />
      <ul className="agent-first-run__examples" aria-label={t("agent.firstRun.examples")}>
        {EXAMPLES.map((id) => (
          <li key={id}>
            <button type="button" disabled={locked || (id === "photo" && !attachReady)} onClick={() => pick(id)}>
              <strong>{t(`agent.firstRun.${id}Title`)}</strong>
              <span>{t(`agent.firstRun.${id}Prompt`)}</span>
              {id === "video" && videoAccountMissing ? <em>{t("agent.firstRun.videoNeedsGrok")}</em> : null}
            </button>
          </li>
        ))}
      </ul>
      <input
        ref={photoInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        hidden
        onChange={(event) => {
          const file = Array.from(event.target.files ?? []).find((item) => item.type.startsWith("image/"));
          event.target.value = "";
          if (!file) return;
          // The sentence follows the photo: filled in before the upload ends (or after it failed), it could be sent
          // with no picture, or against whichever picture was there before.
          void onAttachFiles([file]).then((attached) => {
            if (attached) onPickExample(t("agent.firstRun.photoPrompt"));
          });
        }}
      />
      <p className="agent-first-run__note">{t("agent.firstRun.savedNote")}</p>
      <p className="agent-first-run__note">{t("agent.firstRun.limitNote")}</p>
    </section>
  );
}
