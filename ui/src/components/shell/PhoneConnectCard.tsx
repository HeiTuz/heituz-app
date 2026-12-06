import { Button, Heading, Text } from "../ui";
import { useAccountStatus } from "../../hooks/useAccountStatus";
import { useI18n } from "../../i18n";
import { shellText } from "../../i18n/uiShell";
import { shellNoticeOf } from "../../lib/accountStatus";
import { openAccountSettings } from "../../lib/settingsFocus";
import { useAppStore } from "../../store/useAppStore";

/** Whether the phone's connect card stands above the styles screen: the person put the welcome away and no image account is connected. */
export function useConnectCardVisible(isMobile: boolean): boolean {
  const { status } = useAccountStatus();
  const uiMode = useAppStore((s) => s.uiMode);
  const settingsOpen = useAppStore((s) => s.settingsOpen);
  return isMobile && uiMode === "styles" && !settingsOpen && shellNoticeOf(status, { lowBalancePeriod: null })?.kind === "connectNeeded";
}

/**
 * The first run on a phone (flow brief F2): the styles screen is where a phone starts, so the common area above it asks for an image account
 * with one button. [Connect account] opens the connection block of the settings, where the sign-in button is the second and last step. No modal.
 */
export function PhoneConnectCard() {
  const { locale } = useI18n();
  return (
    <section className="shell-connect-card" aria-labelledby="shell-connect-title" data-testid="phone-connect-card">
      <Heading level={3} id="shell-connect-title">{shellText(locale, "connectCardTitle")}</Heading>
      <Text>{shellText(locale, "connectCardBody")}</Text>
      <Button variant="primary" onClick={() => openAccountSettings("connections")}>{shellText(locale, "connectCardAction")}</Button>
    </section>
  );
}
