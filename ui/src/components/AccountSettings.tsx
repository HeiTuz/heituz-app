import { useState } from "react";
import { useBilling } from "../hooks/useBilling";
import { useGrokStatus } from "../hooks/useGrokStatus";
import { useOAuthStatus } from "../hooks/useOAuthStatus";
import { useAgyStatus, type AgyStatus } from "../hooks/useAgyStatus";
import { useI18n } from "../i18n";
import { Button, InfoTip, type StatusTone } from "./ui";
import { StatusChip } from "./settings/StatusChip";
import { ApiKeyInput } from "./ApiKeyInput";
import { GeminiKeySection } from "./GeminiKeySection";
import { useKeyStatus, type KeyStatus } from "../hooks/useKeyStatus";
import { useQuotaData, NaiQuota } from "./settings/QuotaCard";
import { MenuIcon } from "./icons/MenuIcons";

function OpenAIIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M22.282 9.821a5.985 5.985 0 0 0-.516-4.91 6.046 6.046 0 0 0-6.51-2.9A6.065 6.065 0 0 0 4.981 4.18a5.998 5.998 0 0 0-3.998 2.9 6.049 6.049 0 0 0 .743 7.097 5.98 5.98 0 0 0 .51 4.911 6.051 6.051 0 0 0 6.515 2.9A5.985 5.985 0 0 0 13.26 24a6.056 6.056 0 0 0 5.772-4.206 5.99 5.99 0 0 0 3.997-2.9 6.056 6.056 0 0 0-.747-7.073zM13.26 22.43a4.476 4.476 0 0 1-2.876-1.04l.141-.081 4.779-2.758a.795.795 0 0 0 .392-.681v-6.737l2.02 1.168a.071.071 0 0 1 .038.052v5.583a4.504 4.504 0 0 1-4.494 4.494zM3.6 18.304a4.47 4.47 0 0 1-.535-3.014l.142.085 4.783 2.759a.771.771 0 0 0 .78 0l5.843-3.369v2.332a.08.08 0 0 1-.033.062L9.74 19.95a4.5 4.5 0 0 1-6.14-1.646zM2.34 7.896a4.485 4.485 0 0 1 2.366-1.973V11.6a.766.766 0 0 0 .388.676l5.815 3.355-2.02 1.168a.076.076 0 0 1-.071 0l-4.83-2.786A4.504 4.504 0 0 1 2.34 7.872zm16.597 3.855l-5.833-3.387L15.119 7.2a.076.076 0 0 1 .071 0l4.83 2.791a4.494 4.494 0 0 1-.676 8.105v-5.678a.79.79 0 0 0-.407-.667zm2.01-3.023l-.141-.085-4.774-2.782a.776.776 0 0 0-.785 0L9.409 9.23V6.897a.066.066 0 0 1 .028-.061l4.83-2.787a4.5 4.5 0 0 1 6.68 4.66zm-12.64 4.135l-2.02-1.164a.08.08 0 0 1-.038-.057V6.075a4.5 4.5 0 0 1 7.375-3.453l-.142.08L8.704 5.46a.795.795 0 0 0-.393.681zm1.097-2.365l2.602-1.5 2.607 1.5v2.999l-2.597 1.5-2.612-1.5z" />
    </svg>
  );
}

function GrokIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd" aria-hidden="true">
      <path d="M9.27 15.29l7.978-5.897c.391-.29.95-.177 1.137.272.98 2.369.542 5.215-1.41 7.169-1.951 1.954-4.667 2.382-7.149 1.406l-2.711 1.257c3.889 2.661 8.611 2.003 11.562-.953 2.341-2.344 3.066-5.539 2.388-8.42l.006.007c-.983-4.232.242-5.924 2.75-9.383.06-.082.12-.164.179-.248l-3.301 3.305v-.01L9.267 15.292M7.623 16.723c-2.792-2.67-2.31-6.801.071-9.184 1.761-1.763 4.647-2.483 7.166-1.425l2.705-1.25a7.808 7.808 0 00-1.829-1A8.975 8.975 0 005.984 5.83c-2.533 2.536-3.33 6.436-1.962 9.764 1.022 2.487-.653 4.246-2.34 6.022-.599.63-1.199 1.259-1.682 1.925l7.62-6.815" />
    </svg>
  );
}

function GeminiIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 24A14.304 14.304 0 0 0 0 12 14.304 14.304 0 0 0 12 0a14.305 14.305 0 0 0 12 12 14.305 14.305 0 0 0-12 12" />
    </svg>
  );
}

function statusLabel(t: (key: string) => string, status?: string): string {
  if (status === "ready") return t("settings.account.status.ready");
  if (status === "auth_required") return t("settings.account.status.authRequired");
  if (status === "starting") return t("settings.account.status.starting");
  if (status === "offline") return t("settings.account.status.offline");
  if (status === "no_image_model") return t("settings.account.status.noImageModel");
  if (status === "error") return t("settings.account.status.error");
  return t("settings.account.status.checking");
}

function statusTone(status?: string): StatusTone {
  if (status === "ready") return "done";
  if (status === "error" || status === "offline") return "error";
  return status === undefined || status === "starting" ? "progress" : "warning";
}

/**
 * The OAuth session cards of the two accounts: the route each one takes and its state, in the words of the route. A development
 * build only (it sits in the developer block): the product's connection card (MpwAccountConnections) already says whether each
 * account is connected and what it has left, so these cards would be a second, technical copy of it.
 */
function AccountRouteCards() {
  const { t } = useI18n();
  const oauth = useOAuthStatus();
  const grok = useGrokStatus();

  return (
    <>
      <article className="provider-card">
        <div className="provider-card__head">
          <span className="provider-card__brand"><OpenAIIcon /></span>
          <h4>{t("settings.account.oauthTitle")}</h4>
          <span className="provider-card__eyebrow">{t("settings.account.primaryEyebrow")}</span>
          <StatusChip tone={statusTone(oauth?.status)} label={statusLabel(t, oauth?.status)} />
        </div>
        <div className="settings-row__copy">
          <InfoTip label={t("settings.account.oauthTitle")}>{t("settings.account.oauthBody")}</InfoTip>
        </div>
      </article>

      <article className="provider-card">
        <div className="provider-card__head">
          <span className="provider-card__brand"><GrokIcon /></span>
          <h4>{t("settings.account.grokTitle")}</h4>
          <span className="provider-card__eyebrow">{t("settings.account.grokEyebrow")}</span>
          <StatusChip tone={statusTone(grok?.status)} label={statusLabel(t, grok?.status)} />
        </div>
        <div className="settings-row__copy">
          <InfoTip label={t("settings.account.grokTitle")}>{t("settings.account.grokBody")}</InfoTip>
        </div>
      </article>
    </>
  );
}

type Translate = (key: string, vars?: Record<string, string | number>) => string;
type Quota = ReturnType<typeof useQuotaData>;

function ApiKeyCard({ t }: { t: Translate }) {
  const { data, error } = useBilling();
  const shown = data?.apiKeySource === "env" || data?.apiKeySource === "config" || data?.apiKeyValid === true;
  if (!shown) return null;
  const ready = data?.apiKeyValid === true;
  return (
    <article className="provider-card">
      <div className="provider-card__head">
        <span className="provider-card__brand"><OpenAIIcon /></span>
        <h4>{t("settings.account.apiTitle")}</h4>
        <span className="provider-card__eyebrow">
          {data?.apiKeySource === "config" ? t("settings.account.apiSourceConfig") : t("settings.account.apiSourceEnv")}
        </span>
        <StatusChip tone={error ? "error" : ready ? "done" : "warning"}
          label={error ? t("settings.account.apiUnknown") : ready ? t("settings.account.apiReady") : t("settings.account.apiUnavailable")} />
      </div>
      <div className="settings-row__copy">
        <InfoTip label={t("settings.account.apiTitle")}>{t("settings.account.apiBody")}</InfoTip>
      </div>
    </article>
  );
}

function NaiCard({ t, quota }: { t: Translate; quota: Quota }) {
  const status = quota.loading ? "starting"
    : quota.data?.nai?.authenticated === false ? "auth_required"
    : !quota.data?.nai || quota.data.nai.error ? "error" : "ready";
  return (
    <article className="provider-card">
      <div className="provider-card__head">
        <span className="provider-card__brand">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M5 20V4l14 16V4" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
          </svg>
        </span>
        <h4>{t("settings.account.naiTitle")}</h4>
        <span className="provider-card__eyebrow">{t("settings.account.naiEyebrow")}</span>
        <StatusChip tone={statusTone(status)} label={statusLabel(t, status)} />
      </div>
      <div className="settings-row__copy">
        <InfoTip label={t("settings.account.naiTitle")}>{t("settings.account.naiBody")}</InfoTip>
      </div>
      <NaiQuota data={quota.data} loading={quota.loading} />
    </article>
  );
}

function AgyStatusChip({ t, status, retry }: { t: Translate; status: AgyStatus; retry: () => void }) {
  switch (status.state) {
    case "loading":
      return <StatusChip tone="progress" label={t("settings.account.status.checking")} />;
    case "error":
      return (
        <>
          <StatusChip tone="error" label={t("settings.account.agyStatusCheckFailed")} />
          <Button variant="ghost" size="sm" className="settings-btn" onClick={retry}>{t("settings.account.agyRetry")}</Button>
        </>
      );
    case "ready":
      return (
        <StatusChip tone={status.installed ? "done" : "warning"} label={t(status.installed ? "settings.account.agyInstalled" : "settings.account.agyMissing")} />
      );
  }
}

function AgyStatusBody({ t, status }: { t: Translate; status: AgyStatus }) {
  if (status.state !== "ready") return null;
  if (status.installed) return <p>{t("settings.account.agyInstalledBody")}</p>;
  return (
    <p>
      {t("settings.account.agyMissingBody")}{" "}
      <a href="https://antigravity.google/docs/cli-install" target="_blank" rel="noopener noreferrer">
        {t("settings.account.agyMissingLink")}
      </a>
    </p>
  );
}

function AgyCard({ t }: { t: Translate }) {
  const { status, retry } = useAgyStatus();
  return (
    <article className="provider-card">
      <div className="provider-card__head">
        <span className="provider-card__brand"><GeminiIcon /></span>
        <h4>{t("settings.account.agyTitle")}</h4>
        <span className="provider-card__eyebrow">{t("settings.account.agyEyebrow")}</span>
        <AgyStatusChip t={t} status={status} retry={retry} />
      </div>
      <div className="settings-row__copy">
        <AgyStatusBody t={t} status={status} />
        <InfoTip label={t("settings.account.agyTitle")}>
          {t("settings.account.agyFineprint")}
        </InfoTip>
      </div>
    </article>
  );
}

function KeyInputs({ t, keyStatus, onSaved }: { t: Translate; keyStatus: KeyStatus; onSaved: () => void }) {
  return (
    <>
      <ApiKeyInput
        provider="openai"
        label={t("settings.apiKeys.openai.label")}
        placeholder={t("settings.apiKeys.openai.placeholder")}
        maskedKey={keyStatus.openai?.maskedKey ?? null}
        source={keyStatus.openai?.source ?? "none"}
        configured={keyStatus.openai?.configured ?? false}
        onSaved={onSaved}
      />
      <ApiKeyInput
        provider="xai"
        label={t("settings.apiKeys.xai.label")}
        placeholder={t("settings.apiKeys.xai.placeholder")}
        maskedKey={keyStatus.xai?.maskedKey ?? null}
        source={keyStatus.xai?.source ?? "none"}
        configured={keyStatus.xai?.configured ?? false}
        onSaved={onSaved}
      />
      <ApiKeyInput
        provider="atlascloud"
        label={t("settings.apiKeys.atlascloud.label")}
        placeholder={t("settings.apiKeys.atlascloud.placeholder")}
        maskedKey={keyStatus.atlascloud?.maskedKey ?? null}
        source={keyStatus.atlascloud?.source ?? "none"}
        configured={keyStatus.atlascloud?.configured ?? false}
        onSaved={onSaved}
      />
      <ApiKeyInput
        provider="minimax"
        label={t("settings.apiKeys.minimax.label")}
        placeholder={t("settings.apiKeys.minimax.placeholder")}
        maskedKey={keyStatus.minimax?.maskedKey ?? null}
        source={keyStatus.minimax?.source ?? "none"}
        configured={keyStatus.minimax?.configured ?? false}
        onSaved={onSaved}
      />
      <ApiKeyInput
        provider="nai"
        label={t("settings.apiKeys.nai.label")}
        placeholder={t("settings.apiKeys.nai.placeholder")}
        maskedKey={keyStatus.nai?.maskedKey ?? null}
        source={keyStatus.nai?.source ?? "none"}
        configured={keyStatus.nai?.configured ?? false}
        onSaved={onSaved}
      />
      <GeminiKeySection keyStatus={keyStatus} onSaved={onSaved} />
    </>
  );
}

function ApiKeysAccordion({ t, keyStatus, onSaved }: { t: Translate; keyStatus: KeyStatus; onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <article className="settings-row settings-accordion">
      <button type="button" className="settings-accordion__trigger" onClick={() => setOpen(!open)}>
        <h4>{t("settings.apiKeys.accordionTitle")}</h4>
        <span className={`settings-accordion__arrow${open ? " is-open" : ""}`} aria-hidden="true"><MenuIcon name="chevronDown" /></span>
      </button>
      {open && (
        <div className="settings-accordion__body">
          <KeyInputs t={t} keyStatus={keyStatus} onSaved={onSaved} />
        </div>
      )}
    </article>
  );
}

/** Routes that only a development build offers: the OAuth session cards, API keys, NovelAI, Antigravity. Product builds do not mount this. */
export function DeveloperRouteSettings() {
  const { t } = useI18n();
  const { data: keyStatus, mutate: mutateKeys } = useKeyStatus();
  const quota = useQuotaData();
  return (
    <>
      <AccountRouteCards />
      <ApiKeyCard t={t} />
      {keyStatus?.nai?.configured && <NaiCard t={t} quota={quota} />}
      <AgyCard t={t} />
      {keyStatus && <ApiKeysAccordion t={t} keyStatus={keyStatus} onSaved={() => void mutateKeys()} />}
    </>
  );
}
