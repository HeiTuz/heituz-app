import { useEffect, useState } from "react";
import { useI18n } from "../../i18n";
import { useBusyAction } from "../../hooks/useBusyAction";
import type { DesktopSettingsModel } from "../../hooks/useDesktopSettings";
import { desktopBridge } from "../../lib/desktopShell";
import { DesktopRow, DesktopToggleRow } from "./DesktopSettingsRows";
import { Button, StatusNote } from "../ui";

type CopyKind = "address" | "token";

const MASK = "••••••••••••";

/** Copying goes through the main process, which puts the current value on the clipboard; the page never needs the plain text. */
function CopyButton({ kind }: { kind: CopyKind }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return undefined;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const label = kind === "token" ? t("settings.desktop.phone.copyToken") : t("settings.desktop.phone.copyAddress");
  return (
    <>
      <Button variant="secondary" size="md" className="settings-btn" label={label}
        onClick={() => void desktopBridge()?.copyPhoneValue?.(kind).then((ok) => setCopied(ok), () => setCopied(false))}>
        {copied ? t("settings.desktop.phone.copied") : t("settings.desktop.phone.copy")}
      </Button>
      <span className="sr-only" role="status">{copied ? t("settings.desktop.phone.copied") : ""}</span>
    </>
  );
}

/** The token stays in the main process until the user says yes to its native question; hiding it drops the value from the page again. */
function TokenBox({ model }: { model: DesktopSettingsModel }) {
  const { t } = useI18n();
  const { phone, revealPhoneToken } = model;
  const [token, setToken] = useState<string | null>(null);
  const [declined, setDeclined] = useState(false);
  useEffect(() => { setToken(null); setDeclined(false); }, [phone]);
  const [asking, ask] = useBusyAction(async () => {
    const value = await revealPhoneToken();
    setToken(value);
    setDeclined(value === null);
  });
  const shown = token !== null;
  return (
    <div className="desktop-settings__field">
      <div className="desktop-settings__value-box">
        <code className="desktop-settings__value">{shown ? token : MASK}</code>
        <Button variant="secondary" size="md" className="settings-btn" aria-pressed={shown} disabled={asking} onClick={shown ? () => setToken(null) : ask}>
          {shown ? t("settings.desktop.phone.hideToken") : t("settings.desktop.phone.showToken")}
        </Button>
        <CopyButton kind="token" />
      </div>
      {declined ? <StatusNote tone="error">{t("settings.desktop.error.revealDeclined")}</StatusNote> : null}
    </div>
  );
}

function AddressBox({ addresses }: { addresses: string[] }) {
  const { t } = useI18n();
  return (
    <div className="desktop-settings__value-box">
      <code className="desktop-settings__value">{addresses.length > 0 ? addresses.join("\n") : t("settings.desktop.phone.noAddress")}</code>
      {addresses.length > 0 ? <CopyButton kind="address" /> : null}
    </div>
  );
}

/** Settings > Desktop app: phone access (the switch, where to connect, the sign-in token). Off until the user turns it on. */
export function DesktopPhoneRows({ model }: { model: DesktopSettingsModel }) {
  const { t } = useI18n();
  const { phone, setPhoneAccess, rotatePhoneToken } = model;
  const [switching, toggle] = useBusyAction(() => setPhoneAccess(!phone?.enabled));
  const [reissuing, reissue] = useBusyAction(rotatePhoneToken);
  if (!phone) return null;
  return (
    <>
      {model.phoneDeclined ? <StatusNote tone="error">{t("settings.desktop.error.phoneDeclined")}</StatusNote> : null}
      <DesktopToggleRow
        title={t("settings.desktop.phone.title")}
        ariaLabel={t("settings.desktop.phone.toggle")}
        hint={t("settings.desktop.phone.hint")}
        checked={phone.enabled}
        disabled={!phone.available || switching}
        onChange={toggle}
        note={phone.available ? null : t("settings.desktop.phone.unavailable")}
      />
      {phone.enabled ? (
        <>
          <DesktopRow title={t("settings.desktop.phone.address")}><AddressBox addresses={phone.addresses} /></DesktopRow>
          <DesktopRow title={t("settings.desktop.phone.token")}><TokenBox model={model} /></DesktopRow>
          <DesktopRow title={t("settings.desktop.phone.reissue")} hint={t("settings.desktop.phone.reissueHint")} note={t("settings.desktop.phone.firewall")}>
            <Button variant="secondary" size="md" className="settings-btn" disabled={reissuing} onClick={reissue}>
              {t("settings.desktop.phone.reissue")}
            </Button>
          </DesktopRow>
        </>
      ) : null}
    </>
  );
}
