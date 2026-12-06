import type { CreditPlanAnswer } from "../../../../shared/cloud/plans";
import { Button, Card } from "../ui";
import { InfoTip } from "../controls/InfoTip";
import { HomeSignInNudge } from "./HomeSignInNudge";
import { useGrokStatus } from "../../hooks/useGrokStatus";
import { useOAuthStatus } from "../../hooks/useOAuthStatus";
import { useCreditPlan } from "../../hooks/useCreditPlan";
import { useAccountStatus } from "../../hooks/useAccountStatus";
import { useKeyStatus } from "../../hooks/useKeyStatus";
import { useIsMobile } from "../../hooks/useIsMobile";
import { useI18n } from "../../i18n";
import { homeText } from "../../i18n/uiHome";
import { onboardingShouldOpen, type AccountStatus } from "../../lib/accountStatus";
import { notifyAccountChanged } from "../../lib/accountConnection";
import { homeCreditsOf } from "../../lib/creditPlanModel";
import { homeAccountStateOf, signInNudgeOf, type HomeAccountState, type HomeCredits } from "../../lib/homeAccountState";
import { useOnboardingVisible } from "../../lib/onboardingGate";
import { openAccountSettings } from "../../lib/settingsFocus";
import { subscriptionConnectionOf, type SubscriptionConnection } from "../../lib/subscriptionConnection";
import { ConnectedNextStep } from "../shell/ConnectedNextStep";
import { heldBalanceOf } from "../shell/AccountStrip";

/** The user's AI-account connection on the home screen. Reading it starts nothing; the card only opens the account settings. */
export function useSubscriptionConnection(): SubscriptionConnection {
  return subscriptionConnectionOf(useOAuthStatus(), useGrokStatus());
}

/**
 * The credits the home screen shows: what the caller hands in, else what the credit plan answers once it is `ready` (a build without
 * HeiTuz sign-in never answers that, so the home screen is unchanged there).
 */
function useHomeCredits(given: HomeCredits | null): HomeCredits | null {
  const fromPlan = homeCreditsOf(useCreditPlan());
  return given ?? fromPlan;
}

interface HomeAccountProps {
  readonly connection: SubscriptionConnection;
  /** What the user holds in credits; nothing supplies it before the credit plans exist, so the home screen passes none. */
  readonly credits?: HomeCredits | null;
  /** The credit answer to branch on instead of the shared read; tests hand one in. */
  readonly plan?: CreditPlanAnswer | null;
  /** The account status to judge by instead of the shared read (the same one the phone's chip and the rail read); tests hand one in. */
  readonly status?: Pick<AccountStatus, "image">;
}

/** The card's state: the shared account status, the sign-in answers' expired names and the credits held. */
function useHomeAccountState({ connection, credits: given = null, status: handed }: HomeAccountProps): { state: HomeAccountState; shared: AccountStatus } {
  const credits = useHomeCredits(given);
  const shared = useAccountStatus().status;
  return { state: homeAccountStateOf(handed ?? shared, connection, credits), shared };
}

/**
 * The balance this card shows. It is the rail's and the phone chip's own rule (`heldBalanceOf`: credits are available, or were granted and are used up),
 * so the three never disagree about whether there is a balance to look at. A caller that hands its credits in (a test) is judged by those.
 */
export function balanceShownBy(state: HomeAccountState, shared: AccountStatus, handedCredits: boolean): number | null {
  if (!handedCredits) return heldBalanceOf(shared);
  return state.kind === "connected" || state.kind === "creditsOnly" ? (state.credits?.available ?? null) : null;
}

/**
 * The pill that says which account is connected, and the balance as a button once credits are held (it opens the credit block of the settings). Nothing
 * while the state is not known. On a phone the head's chip already says the balance, so the card does not say it a second time.
 */
export function HomeAccountPill(props: HomeAccountProps) {
  const { t, locale } = useI18n();
  const phone = useIsMobile();
  const { state, shared } = useHomeAccountState(props);
  const balance = balanceShownBy(state, shared, props.credits != null);
  if (state.kind !== "connected" && balance === null) return null;
  const connected = state.kind === "connected"
    ? (state.lanes.length > 0 ? t("home.account.connected", { lane: state.lanes.join(" · ") }) : homeText(locale, "accountKeyConnected")) : null;
  return (
    <>
      {connected ? <span className="home-account-pill">{connected}</span> : null}
      {balance !== null && !phone ? (
        <Button className="home-account-balance" title={homeText(locale, "balanceOpen")} onClick={() => openAccountSettings("plan")}>
          {t("credits.balance", { n: balance })}
        </Button>
      ) : null}
    </>
  );
}

/** The state is not known to be fine: the status could not be read. The card says so and checks again on request; the key list is the read that fails. */
function UnreadableCard() {
  const { locale } = useI18n();
  const { mutate } = useKeyStatus();
  // Every read the verdict comes from is asked again: the key list, and the ChatGPT and Grok answers through the shared account event.
  const recheck = () => { notifyAccountChanged(); void mutate(); };
  return (
    <section className="home-connect" aria-labelledby="home-connect-title" data-account-state="unreadable">
      <Card className="home-connect__card" padding={3}>
        <div className="home-connect__lead">
          <span id="home-connect-title" className="home-connect__title">{homeText(locale, "unreadableTitle")}</span>
          <p className="home-connect__reason">{homeText(locale, "unreadableBody")}</p>
        </div>
        <div className="home-connect__actions">
          <Button className="home-connect__action" onClick={recheck}>{homeText(locale, "unreadableAction")}</Button>
        </div>
      </Card>
    </section>
  );
}

interface NeededCardProps {
  readonly expired?: readonly string[] | undefined;
  readonly planReady: boolean;
  readonly nudge: boolean;
}

/** Nothing is connected: the one connect action first, then the way to a plan where one is open, and the HeiTuz sign-in suggestion. */
function NeededCard({ expired, planReady, nudge }: NeededCardProps) {
  const { t } = useI18n();
  const names = expired?.length ? expired.join(" · ") : null;
  // An account whose login ended is asked to log in again; "connect" would read as if nothing had ever been set up.
  const title = names ? t("home.connect.expiredTitle", { accounts: names }) : t("home.connect.title");
  const reason = names ? t("home.connect.expiredBody") : t("home.connect.reason");
  return (
    <section className="home-connect" aria-labelledby="home-connect-title" data-account-state="needed">
      <Card className="home-connect__card" padding={3}>
        <div className="home-connect__lead">
          <span id="home-connect-title" className="home-connect__title">{title}</span>
          <p className="home-connect__reason">{reason}</p>
        </div>
        <div className="home-connect__actions">
          <Button variant="primary" className="home-connect__action" onClick={() => openAccountSettings("connections")}>{names ? t("home.connect.expiredAction") : t("home.connect.action")}</Button>
          {planReady ? (
            <span className="home-connect__plan">
              <button type="button" className="home-connect__link" onClick={() => openAccountSettings("plan")}>{t("home.connect.creditsNote")}</button>
              <InfoTip label={t("home.connect.creditsNote")}>{t("home.connect.creditsInfo")}</InfoTip>
            </span>
          ) : null}
        </div>
        {nudge ? <HomeSignInNudge kind="connect" /> : null}
      </Card>
    </section>
  );
}

/**
 * The account and credit card of the home screen. One state decides it (`homeAccountStateOf`, from the account status the phone's chip and the
 * rail also read), so the card and the chip say the same thing:
 *  - not known yet: nothing (no card flashes by for a user who is connected);
 *  - could not be read: "could not check" with [check again];
 *  - nothing connected: the connect card (log in again for an account whose login ended), or a quiet hint and the balance when credits are held;
 *  - connected: the account, the balance as a button and the next step after a first connection.
 * The first-run welcome already asks for an account, so the connect card waits from the moment the welcome is due. The credit-plan link shows only
 * once a plan answers `ready` with payments open (not in the beta): before that there is no plan to open, so nothing points at one.
 */
export function HomeConnectCards(props: HomeAccountProps) {
  const { t, locale } = useI18n();
  const { state, shared: status } = useHomeAccountState(props);
  const sharedPlan = useCreditPlan();
  const answer = props.plan !== undefined ? props.plan : sharedPlan;
  const planReady = answer?.state === "ready" && answer.paymentsOpen !== false;
  const onboardingVisible = useOnboardingVisible();
  const welcomeDue = onboardingShouldOpen(status, { settingsOpen: false, anyModalOpen: false });
  if (state.kind === "unknown") return null;
  // The first-run welcome already asks for an account; the card waits from the moment the welcome is due (the account status says it opens), not
  // only while it is drawn, so the two never show side by side. It comes back when the welcome goes.
  if ((onboardingVisible || welcomeDue) && (state.kind === "connect" || state.kind === "unreadable")) return null;
  if (state.kind === "unreadable") return <UnreadableCard />;
  if (state.kind === "creditsOnly") {
    return (
      <p className="home-connect home-connect__hint" data-account-state="creditsOnly">
        <button type="button" className="home-connect__link" onClick={() => openAccountSettings("connections")}>{t("home.connect.creditsUserNote")}</button>
        <InfoTip label={t("home.connect.creditsUserNote")}>{t("home.connect.creditsUserInfo")}</InfoTip>
        <HomeAccountPill {...props} />
      </p>
    );
  }
  const nudge = signInNudgeOf(answer, state);
  if (state.kind === "connected") {
    return (
      <>
        <section className="home-account" aria-label={homeText(locale, "accountCardLabel")} data-account-state="connected">
          <Card className="home-account__card" padding={2}><HomeAccountPill {...props} /></Card>
        </section>
        <ConnectedNextStep />
        {nudge === "account" ? <section className="home-connect" aria-label={t("home.signIn.note")}><HomeSignInNudge kind="account" /></section> : null}
      </>
    );
  }
  return <NeededCard expired={state.expired} planReady={planReady} nudge={nudge === "connect"} />;
}
