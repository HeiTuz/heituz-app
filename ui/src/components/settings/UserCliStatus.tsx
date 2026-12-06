import { useI18n } from "../../i18n";
import { Button, InfoTip, type StatusTone } from "../ui";
import { StatusChip } from "./StatusChip";
import { useUserCliStatus } from "../../hooks/useUserCliStatus";
import type { UserCliName, UserCliState, UserCliStatus as Status } from "../../../../lib/userCli/status";

export const CLI_TONE: Record<UserCliState, StatusTone> = {
  ready: "done", not_installed: "warning", not_executable: "warning", not_logged_in: "warning", unsupported_version: "warning", check_failed: "warning",
};

export const CLI_SHOWN: readonly UserCliName[] = ["codex", "claude"];

/** The one line that says what to do next, from the state (and for a file that cannot run, why): a key below `cli.`. */
export function cliHintKey(cli: UserCliName, status: Status | undefined): string | null {
  if (!status || status.state === "ready") return null;
  switch (status.state) {
    case "not_installed": return status.reason === "only_bundled_copy" ? "hint.onlyBundled" : `hint.${cli}.notInstalled`;
    case "not_logged_in": return `hint.${cli}.notLoggedIn`;
    case "not_executable": return `reason.${status.reason ?? "version_failed"}`;
    case "unsupported_version": return status.reason === "newer_than_checked" ? "hint.newerThanChecked" : "hint.unsupported";
    case "check_failed": return "hint.checkFailed";
  }
}

export function CliRow({ cli, status, unread }: { cli: UserCliName; status: Status | undefined; unread: boolean }) {
  const { t } = useI18n();
  const state: UserCliState | null = status?.state ?? null;
  const key = cliHintKey(cli, status);
  const version = status?.version ?? "";
  return (
    <li className="cli-status__row" data-cli={cli} data-state={state ?? "unread"}>
      <span className="cli-status__name">{t(`cli.name.${cli}`)}</span>
      <StatusChip tone={state ? CLI_TONE[state] : "progress"} label={state ? t(`cli.state.${state}`, { version }) : t(unread ? "cli.state.unread" : "cli.state.checking")} />
      {key ? <p className="cli-status__hint">{t(`cli.${key}`, { min: status?.minVersion ?? "", version })}</p> : null}
      {status?.path ? <p className="settings-row__microcopy">{t("cli.foundAt", { path: status.path })}</p> : null}
    </li>
  );
}

/**
 * The agent CLIs on this computer (Codex, Claude Code), each in one of the states a user can act on: not installed, cannot run,
 * wrong version, not logged in, ready. The app ships none of them and image generation does not use them; they are for the
 * agent features that run the user's own tool.
 */
export function UserCliStatus({ only }: { only?: readonly UserCliName[] } = {}) {
  const { t } = useI18n();
  const { statuses, loading, failed, recheck } = useUserCliStatus();
  const shown = only ?? CLI_SHOWN;
  return (
    <article className="provider-card" aria-labelledby="cli-status-title">
      <div className="settings-row__copy">
        <h4 id="cli-status-title" className="sr-only">{t("cli.title")}</h4>
        <InfoTip label={t("cli.section")}>{t("cli.lead")}</InfoTip>
      </div>
      <ul className="cli-status">
        {shown.map((cli) => <CliRow key={cli} cli={cli} status={statuses?.[cli]} unread={failed && !loading} />)}
      </ul>
      <Button variant="secondary" size="md" className="settings-btn" disabled={loading} onClick={() => void recheck()}>
        {loading ? t("cli.checking") : t("cli.recheck")}
      </Button>
    </article>
  );
}
