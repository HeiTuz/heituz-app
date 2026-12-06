import { SideNavItem } from "../ui";
import { useAccountStatus } from "../../hooks/useAccountStatus";
import { useI18n } from "../../i18n";
import { shellText, type ShellKey } from "../../i18n/uiShell";
import type { AccountStatus } from "../../lib/accountStatus";
import { openAccountSettings } from "../../lib/settingsFocus";
import { IconAccount, IconCredits } from "./railItems";

const IMAGE_STATE_WORD: Record<AccountStatus["image"]["state"], ShellKey> = {
  connected: "accountConnected",
  checking: "accountChecking",
  notConnected: "accountNeeded",
  unreadable: "accountNeeded",
};

/** The word for the image account's state. A failed read is not "not connected": it says it could not be checked. */
export function accountWordKey(status: AccountStatus): ShellKey {
  return status.image.state === "unreadable" ? "accountUnreadable" : IMAGE_STATE_WORD[status.image.state];
}

/**
 * Only someone who holds credits sees a balance: credits are available, or were granted and are used up (`low` is that case at zero). An
 * account that is signed in to HeiTuz and never received credits has a balance of 0 and nothing to look at, so no item is drawn for it.
 */
export function heldBalanceOf(status: AccountStatus): number | null {
  const { balance, low } = status.credits;
  return balance !== null && (balance > 0 || low) ? balance : null;
}

/**
 * The rail's account items (R5). The account item names the image account's state in words (a dot over the icon only marks a state that
 * needs a look, the word is never left out); it opens the connection block of the settings. The balance item is for people who hold
 * credits and opens the credit block of the settings. Both are rail items of the bottom, so they keep the rail's own look.
 */
export function AccountStrip() {
  const { locale } = useI18n();
  const { status } = useAccountStatus();
  const word = shellText(locale, accountWordKey(status));
  const attention = status.image.state === "notConnected" || status.image.state === "unreadable";
  const balance = heldBalanceOf(status);
  const accountLabel = shellText(locale, "accountItem");
  return (
    <>
      <SideNavItem
        label={attention ? accountLabel : `${accountLabel} · ${word}`}
        badge={attention ? word : undefined}
        badgeLabel={word}
        icon={<IconAccount />}
        className="nav-rail__item nav-rail__account"
        data-testid="rail-account"
        onClick={() => openAccountSettings("connections")}
      />
      {balance !== null ? (
        <SideNavItem
          label={shellText(locale, "balanceItem", { n: balance.toLocaleString(locale) })}
          icon={<IconCredits />}
          className="nav-rail__item nav-rail__balance"
          data-testid="rail-balance"
          onClick={() => openAccountSettings("plan")}
        />
      ) : null}
    </>
  );
}
