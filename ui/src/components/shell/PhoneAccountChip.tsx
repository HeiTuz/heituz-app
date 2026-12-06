import { StatusMark } from "../ui";
import { useAccountStatus } from "../../hooks/useAccountStatus";
import { useI18n } from "../../i18n";
import { shellText } from "../../i18n/uiShell";
import { openAccountSettings } from "../../lib/settingsFocus";
import { accountWordKey, heldBalanceOf } from "./AccountStrip";

/**
 * The phone's one account chip (R5): the image account's state in words with its icon, and the balance beside it for people who hold credits.
 * It opens the connection block, or the credit block of the settings when the balance is what was pressed. Drawn on screens whose head is free.
 */
export function PhoneAccountChip() {
  const { locale } = useI18n();
  const { status } = useAccountStatus();
  const state = status.image.state;
  const tone = state === "connected" ? "done" : state === "checking" ? "info" : "warning";
  const balance = heldBalanceOf(status);
  return (
    <div className="shell-chip shell-chip--account" role="group" aria-label={shellText(locale, "phoneChipAria")} data-testid="phone-account-chip">
      <button type="button" className="shell-chip__press" onClick={() => openAccountSettings("connections")}>
        <StatusMark tone={tone} label={shellText(locale, accountWordKey(status))} />
      </button>
      {balance !== null ? (
        <button type="button" className="shell-chip__press shell-chip__balance" onClick={() => openAccountSettings("plan")}>
          {shellText(locale, "balanceItem", { n: balance.toLocaleString(locale) })}
        </button>
      ) : null}
    </div>
  );
}
