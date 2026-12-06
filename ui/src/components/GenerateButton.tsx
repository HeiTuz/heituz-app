import { useEffect, useRef } from "react";
import { useAppStore } from "../store/useAppStore";
import { useI18n } from "../i18n";
import { GenerationSummary } from "./GenerationSummary";
import { useMpwStore } from "../store/mpwStore";
import { effectiveCoreGenerationMode } from "../lib/coreGenerationMode";
import { CreditFixtureGenerateButton } from './credit-fixture/CreditFixtureGenerateButton';
import { ClassicHoldNotice } from "./ClassicHoldNotice";
import { MpwBlockedNotice, useMpwRunBlocked } from "./composer/MpwBlockedNotice";
import { TemplateOnlyNotice, useTemplateOnlyReasons } from "./composer/TemplateOnlyNotice";
import { costLineStopsRun } from "../lib/costLine";
import { useCostLine } from "./form/useCostLine";
import { CostLine } from "./form/CostLine";
import { LaneCooldownNotice, useLaneCooldown } from "./form/LaneCooldownNotice";
import { AccountCountEstimate } from "./form/AccountCountEstimate";
import { composePrompt } from "../lib/promptInput";
import { activeCapabilityOf } from "../lib/capabilityFacts";
import { laneConnectionOf } from "../lib/subscriptionConnection";
import { useOAuthStatus } from "../hooks/useOAuthStatus";
import { useGrokStatus } from "../hooks/useGrokStatus";
import { useAccountStatus } from "../hooks/useAccountStatus";
import { generateEntryOf } from "./composer/generateEntry";
import { answerGenerateFocus, useGenerateFocusRequest } from "../store/promptFocus";
import { GenerateEntryReason, GenerateEntrySlot } from "./composer/GenerateEntrySlot";

type GenerateButtonProps = {
  fixture?: boolean;
  onGenerate?: () => void;
  /** The same values are already being generated (the create form's template run): pressing again would pay twice. */
  blocked?: boolean;
  /** Whether the requests in doubt are listed above the button. The create form lists them itself, outside its sticky footer. */
  showHolds?: boolean;
  /** The create form's first run: beside the button only the cost line stays (an amount is never folded away), and the readiness check is the form's own "more" action. */
  minimal?: boolean;
};

export function GenerateButton({ fixture = false, onGenerate, blocked = false, showHolds = true, minimal = false }: GenerateButtonProps = {}) {
  const activeGenerations = useAppStore((s) => s.activeGenerations);
  const generate = useAppStore((s) => s.generate);
  const openReadinessPopup = useAppStore((s) => s.openReadinessPopup);
  const missingElementIds = useAppStore((s) => s.missingElementIds ?? []);
  const { t } = useI18n();

  const loading = activeGenerations > 0, cooldown = useLaneCooldown(useAppStore((s) => s.provider));
  const missingBlocked = missingElementIds.length > 0;
  // More references than the selected model takes: the tray says so in an alert, and nothing is sent until some are removed.
  const refsMax = useAppStore((s) => s.activeReferenceLimit());
  const refsCount = useAppStore((s) => s.trayItems.length);
  const refsOver = refsCount > refsMax;
  const preparing = useMpwStore((s) => s.phase === "preparing");
  // MPW is on and has no usable account: nothing is planned or sent, the notice below says why. A video run does not use MPW (the
  // entry goes to the video path before the MPW check), so it is never stopped by it.
  const video = useAppStore((s) => effectiveCoreGenerationMode(s) === "video");
  const mpwBlocked = useMpwRunBlocked() && !video;
  // A credit model with no way to run (a product build before the credit plans exist, or a lane that is not ready) and a lane that
  // only the template run can use, with something on that the template does not carry: the cost line and the notice say why.
  const creditsStopped = costLineStopsRun(useCostLine());
  const templateOnlyStopped = useTemplateOnlyReasons().length > 0;
  // An empty composed prompt or a selected subscription-billed model whose lane account is certainly not connected both keep the
  // button off; the reason line below the button says which. "unknown" account state never blocks.
  const promptEmpty = composePrompt(useAppStore((s) => s.prompt), useAppStore((s) => s.insertedPrompts)) === "";
  const capability = useAppStore(activeCapabilityOf);
  const subscriptionBilling = capability?.billing === "subscription";
  const oauth = useOAuthStatus();
  const grok = useGrokStatus();
  const lane = useAppStore((s) => s.provider);
  const accountMissing = subscriptionBilling
    && laneConnectionOf(lane, oauth, grok) === "disconnected";
  const entryBlocked = promptEmpty || accountMissing;
  // Where the user's own account is what pays and none is connected (or the answer is not in), the slot holds the one step that frees the button.
  const entry = generateEntryOf(capability?.billing, useAccountStatus().status.image.state);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const focusWanted = useGenerateFocusRequest((state) => state.pending);
  useEffect(() => { if (focusWanted) answerGenerateFocus(buttonRef.current); }, [focusWanted, entry]);
  if (fixture) return <CreditFixtureGenerateButton/>;

  return (
    <>
    {showHolds ? <ClassicHoldNotice /> : null}
    {video ? null : <MpwBlockedNotice />}
    <TemplateOnlyNotice /><LaneCooldownNotice remaining={cooldown} /><AccountCountEstimate />
    {blocked ? <p role="status" id="generate-blocked-note" className="generate-row__blocked">{t("form.inFlightSame")}</p> : null}
    <div className={`generate-row${minimal ? " generate-row--solo" : ""}`} title={t("prompt.hint")}>
      {minimal ? <div className="generate-row__cost" aria-live="polite"><CostLine /></div> : <GenerationSummary />}
      {entry !== "ready" ? <GenerateEntrySlot entry={entry} /> : <button
        ref={buttonRef}
        type="button"
        className={`generate-btn foil-hover${loading ? " generate-btn--active" : ""}`}
        disabled={entryBlocked || missingBlocked || refsOver || preparing || blocked || mpwBlocked || creditsStopped || templateOnlyStopped || cooldown > 0}
        aria-describedby={blocked ? "generate-blocked-note" : templateOnlyStopped ? "template-only-notice"
          : entryBlocked ? "generate-reason" : undefined}
        title={missingBlocked
          ? t("toast.missingElements")
          : refsOver ? t("prompt.refOverProviderLimit", { max: refsMax, excess: refsCount - refsMax })
          : accountMissing ? t("form.connectFirst")
          : promptEmpty ? t("toast.promptRequired") : undefined}
        onClick={() => { if (onGenerate) onGenerate(); else void generate(); }}
      >
        {t("generate.button")}
        {loading ? (
          <span className="generate-btn__count" aria-label={t("generate.buttonLoading", { n: activeGenerations })}>
            {activeGenerations}
          </span>
        ) : null}
      </button>}
      {minimal ? null : <button
        type="button"
        className="generate-row__readiness"
        onClick={openReadinessPopup}
        title={t("readiness.openTitle")}
        aria-label={t("readiness.openTitle")}
      >
        ?
      </button>}
    </div>
    {/* The reason sits directly under the button it explains, not above the summary lines. */}
    {entry !== "ready" ? <GenerateEntryReason entry={entry} /> : accountMissing ? <p role="status" id="generate-reason" className="generate-row__reason">{t("form.connectFirst")}</p>
      : promptEmpty ? <p role="status" id="generate-reason" className="generate-row__reason">{t("toast.promptRequired")}</p> : null}
    </>
  );
}
