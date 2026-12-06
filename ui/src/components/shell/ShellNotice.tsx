import { useState } from "react";
import { Button, Notice } from "../ui";
import { useAccountStatus } from "../../hooks/useAccountStatus";
import { useI18n } from "../../i18n";
import { shellText } from "../../i18n/uiShell";
import { shellNoticeOf, type ShellNotice as ShellNoticeKind } from "../../lib/accountStatus";
import { openAccountSettings } from "../../lib/settingsFocus";
import { LOW_BALANCE_NOTICE_DISMISSED_STORAGE_KEY } from "../../store/persistenceRegistry";
import { useAppStore } from "../../store/useAppStore";

function readDismissedPeriod(): string | null {
  try {
    return localStorage.getItem(LOW_BALANCE_NOTICE_DISMISSED_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeDismissedPeriod(period: string): void {
  try { localStorage.setItem(LOW_BALANCE_NOTICE_DISMISSED_STORAGE_KEY, period); } catch { /* best-effort: storage may be unavailable or over quota */ }
}

/** The tone, the words and the place the action goes, for each line the shell may show. */
function noticeFacts(notice: ShellNoticeKind, locale: Parameters<typeof shellText>[0]) {
  switch (notice.kind) {
    case "lowBalance":
      return { testId: "shell-notice-lowBalance", tone: "info" as const, title: shellText(locale, "noticeLow", { n: notice.balance.toLocaleString(locale) }), action: shellText(locale, "noticeLowAction"), go: () => openAccountSettings("plan") };
    case "pastDue":
      return { testId: "shell-notice-pastDue", tone: "warning" as const, title: shellText(locale, "noticePastDue"), action: shellText(locale, "noticePastDueAction"), go: () => openAccountSettings("plan") };
    case "connectNeeded":
      return { testId: "shell-notice-connectNeeded", tone: "info" as const, title: shellText(locale, "noticeConnect"), action: shellText(locale, "noticeConnectAction"), go: () => openAccountSettings("connections") };
  }
}

/**
 * The one line the shell may show above a screen (R5): a low balance, a payment that failed, a missing connection. It is the answer of
 * `shellNoticeOf` and says nothing else: never "not enough credits" (that belongs to an attempt to run), never a second line. It is not
 * blocking and it can be closed: a low-balance line closed stays closed for the whole grant period (the period is stored on this device),
 * the other two stay closed until the page is loaded again. The settings page and a phone's styles screen (which has its own card) show none.
 */
export function ShellNotice({ suppressConnect = false }: { readonly suppressConnect?: boolean }) {
  const { locale } = useI18n();
  const { status } = useAccountStatus();
  const settingsOpen = useAppStore((s) => s.settingsOpen);
  const [period, setPeriod] = useState<string | null>(readDismissedPeriod);
  const [closed, setClosed] = useState<ReadonlySet<ShellNoticeKind["kind"]>>(new Set());
  const notice = shellNoticeOf(status, { lowBalancePeriod: period });
  if (!notice || settingsOpen || closed.has(notice.kind) || (suppressConnect && notice.kind === "connectNeeded")) return null;
  const facts = noticeFacts(notice, locale);
  const close = () => {
    if (notice.kind === "lowBalance") { writeDismissedPeriod(notice.grantPeriodId); setPeriod(notice.grantPeriodId); return; }
    setClosed(new Set([...closed, notice.kind]));
  };
  return (
    // The band's own tint is see-through; the frame gives it a solid ground, since the line floats over the screen.
    <div className="shell-notice-frame" role={notice.kind === "pastDue" ? "status" : undefined}>
      <Notice
        tone={facts.tone}
        title={facts.title}
        onDismiss={close}
        dismissLabel={shellText(locale, "noticeDismiss")}
        endContent={<Button size="sm" variant="secondary" onClick={facts.go}>{facts.action}</Button>}
        className="shell-notice"
        data-testid={facts.testId}
      />
    </div>
  );
}
