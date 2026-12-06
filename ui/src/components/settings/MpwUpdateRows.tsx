import { Fragment, type ReactNode } from "react";
import { useI18n } from "../../i18n";
import { useBusyAction } from "../../hooks/useBusyAction";
import { useMpwBundle, type MpwBundleModel } from "../../hooks/useMpwBundle";
import { mpwCheckResult, mpwNextStartShown, mpwRestartApplies, mpwRevertOffered, type MpwBundleView } from "../../lib/mpwBundle";
import { DesktopRow, DesktopToggleRow } from "./DesktopSettingsRows";
import { Button } from "../ui";

type Translate = (key: string, vars?: Record<string, string | number>) => string;

function checkTime(at: string, locale: string | undefined): string {
  const time = new Date(at);
  return Number.isNaN(time.getTime()) ? at : time.toLocaleString(locale, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** The last check; a server that started with updates off made none and read no saved one, which is not "never". */
function checkPart(t: Translate, locale: string | undefined, bundle: MpwBundleView): string {
  if (!bundle.autoUpdate.running) return t("mpw.update.status.notChecking");
  const { lastCheck } = bundle;
  if (!lastCheck) return t("mpw.update.status.neverChecked");
  return t("mpw.update.status.lastCheck", { time: checkTime(lastCheck.at, locale), result: t(`mpw.update.result.${mpwCheckResult(lastCheck.outcome)}`) });
}

/** One line: the release in use and where it came from, the shipped one, a waiting one, another one the next start goes to, and the last check. */
function statusLine(t: Translate, locale: string | undefined, bundle: MpwBundleView): string {
  const parts = [
    t("mpw.update.status.active", { version: bundle.active.version, origin: t(`mpw.update.origin.${bundle.active.origin}`) }),
    t("mpw.update.status.bundled", { version: bundle.bundled.version }),
  ];
  if (bundle.pending) parts.push(t("mpw.update.status.pending", { version: bundle.pending.version }));
  if (bundle.next && mpwNextStartShown(bundle)) parts.push(t("mpw.update.status.next", { version: bundle.next.version, origin: t(`mpw.update.origin.${bundle.next.origin}`) }));
  parts.push(checkPart(t, locale, bundle));
  return parts.join(" · ");
}

/** Why the switch may not do what it says right now, in the order that matters most to the reader. */
function switchNote(t: Translate, bundle: MpwBundleView): string | null {
  const { source, setting, running } = bundle.autoUpdate;
  if (source === "env") return t("mpw.update.envLocked");
  if (!bundle.keysReady) return t("mpw.update.noKeys");
  return setting !== running ? t("mpw.update.nextStart") : null;
}

/** What stands under the release line, each sentence once: after going back, that says what the lines before it would. */
function releaseNotes(t: Translate, model: MpwBundleModel, applies: boolean, revertOffered: boolean): ReactNode[] {
  const notes: ReactNode[] = [];
  if (applies && model.guest) notes.push(<span>{t("mpw.update.restartGuest")}</span>);
  else if (applies && !model.restart && !model.reverted) notes.push(<span>{t("mpw.update.restartLater")}</span>);
  if (revertOffered && !model.reverted) notes.push(<span>{t("mpw.update.revertHint")}</span>);
  if (model.reverted) notes.push(<span role="status">{t("mpw.update.reverted")}</span>);
  if (model.restartFailed) notes.push(<span role="alert">{t("mpw.update.restartFailed")}</span>);
  return notes;
}

function ReleaseRow({ model, bundle }: { model: MpwBundleModel; bundle: MpwBundleView }) {
  const { t, locale } = useI18n();
  const [restarting, restart] = useBusyAction(model.restart ?? (() => undefined));
  const [reverting, revert] = useBusyAction(model.revert);
  const applies = mpwRestartApplies(bundle), revertOffered = mpwRevertOffered(bundle);
  const notes = releaseNotes(t, model, applies, revertOffered);
  return (
    <DesktopRow title={t("mpw.update.status.title")} hint={<span role="status">{statusLine(t, locale, bundle)}</span>}
      note={notes.length > 0 ? notes.map((note, index) => <Fragment key={index}>{index > 0 ? " " : null}{note}</Fragment>) : undefined}>
      {(applies && model.restart) || revertOffered ? (
        <div className="desktop-settings__actions">
          {applies && model.restart ? (
            <Button variant="secondary" size="md" className="settings-btn" disabled={restarting} onClick={restart}>{t("mpw.update.restart")}</Button>
          ) : null}
          {revertOffered ? (
            <Button variant="secondary" size="md" className="settings-btn" disabled={reverting} onClick={revert}>{t("mpw.update.revert")}</Button>
          ) : null}
        </div>
      ) : null}
    </DesktopRow>
  );
}

/** Settings > MPW: the automatic update switch, and which MPW release the app works with. */
export function MpwUpdateRows() {
  const { t } = useI18n();
  const model = useMpwBundle();
  const { bundle } = model;
  if (!bundle) return model.readFailed ? <DesktopRow title={t("mpw.update.title")} hint={<span role="alert">{t("mpw.update.readFailed")}</span>} /> : null;
  const note = switchNote(t, bundle);
  return (
    <>
      <DesktopToggleRow
        title={t("mpw.update.title")}
        hint={t("mpw.update.privacy")}
        checked={bundle.autoUpdate.setting}
        disabled={bundle.autoUpdate.source === "env"}
        onChange={(enabled) => void model.setAutoUpdate(enabled)}
        note={note || model.saveFailed ? (
          <>
            {note ? <span>{note} </span> : null}
            {model.saveFailed ? <span role="alert">{t("mpw.update.saveFailed")}</span> : null}
          </>
        ) : undefined}
      />
      <ReleaseRow model={model} bundle={bundle} />
    </>
  );
}
