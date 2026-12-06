import { PageHeader } from "../shell/PageHeader";
import { PhoneAccountChip } from "../shell/PhoneAccountChip";
import { useAccountStatus } from "../../hooks/useAccountStatus";
import { useIsMobile } from "../../hooks/useIsMobile";
import { useI18n } from "../../i18n";
import { homeText } from "../../i18n/uiHome";
import { homeCreditsOf } from "../../lib/creditPlanModel";
import { homeAccountStateOf } from "../../lib/homeAccountState";
import { useCreditPlan } from "../../hooks/useCreditPlan";
import { HomeActionCards } from "./HomeActionCards";
import { HomeConnectCards, useSubscriptionConnection } from "./HomeAccount";
import { HomeHoldCard } from "./HomeHoldCard";
import { HomeRecentRow } from "./HomeRecentRow";
import { HomeStylePresets } from "./HomeStylePresets";

/**
 * The home screen: the head (a phone puts its account chip there), the account and credit card, the four ways to start, what is waiting on a
 * check, the last results to pick up from and the feed's presets. The first thing to do is the largest: connecting an account while none is,
 * otherwise Create.
 */
export function HomeHero({ onStart }: { onStart: () => void }) {
  const { t, locale } = useI18n();
  const isMobile = useIsMobile();
  const connection = useSubscriptionConnection();
  const { status } = useAccountStatus();
  const state = homeAccountStateOf(status, connection, homeCreditsOf(useCreditPlan()));
  return (
    <div className="home-studio">
      <PageHeader title={t("nav.home")} description={homeText(locale, "homeSubtitle")} className="home-studio__head"
        actions={isMobile ? <PhoneAccountChip /> : undefined} />
      <HomeConnectCards connection={connection} />
      <HomeActionCards state={state} onStart={onStart} />
      <HomeHoldCard />
      <section className="home-workspace__recent" aria-labelledby="home-recent-title">
        <h2 id="home-recent-title">{t("home.recentTitle")}</h2>
        <HomeRecentRow />
      </section>
      <HomeStylePresets />
    </div>
  );
}
