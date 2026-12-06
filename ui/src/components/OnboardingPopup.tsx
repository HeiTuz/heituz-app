import { useEffect, useId, useState } from "react";
import type { AccountStatus } from "../lib/accountStatus";
import { useI18n } from "../i18n";
import { useAppStore } from "../store/useAppStore";
import { IS_DEV_UI } from "../lib/devMode";
import { onboardingShouldOpen } from "../lib/accountStatus";
import { setOnboardingVisible } from "../lib/onboardingGate";
import { openAccountSettings } from "../lib/settingsFocus";
import { useAccountStatus } from "../hooks/useAccountStatus";
import { useFirstRunStore } from "../store/firstRunStore";
import { BrandMark } from "./BrandMark";
import { InfoTip } from "./controls/InfoTip";
import { Button, Modal, useAnyModalOpen } from "./ui";
import "../styles/ui-dialogs.css";

function Step({ num, current, title, hint }: { num: number; current?: boolean; title: string; hint: string }) {
  return (
    <li className={current ? "onboarding__step is-current" : "onboarding__step"} aria-current={current ? "step" : undefined}>
      <span className="onboarding__step-num" aria-hidden="true">{num}</span>
      <span>
        <span className="onboarding__step-title" title={hint}>{title}</span>
      </span>
    </li>
  );
}

function Choice({ title, body, badge, primary, onChoose }: {
  title: string;
  body: string;
  badge?: string;
  primary?: boolean;
  onChoose: () => void;
}) {
  const description = useId();
  return (
    <div className="onboarding__choice-row"><Button
      variant={primary ? "primary" : "secondary"}
      className="onboarding__choice"
      onClick={onChoose}
      data-modal-initial-focus={primary ? true : undefined}
      aria-describedby={description}
      label={title}
    >
      <span className="onboarding__choice-head">
        <span>{title}</span>
        {badge ? <span className="onboarding__badge">{badge}</span> : null}
      </span>
    </Button><InfoTip label={title} describedById={description}>{body}</InfoTip></div>
  );
}

/**
 * Whether the welcome is up. `onboardingShouldOpen` is a rule for OPENING it, and it stands down for any other modal. The welcome is itself a
 * modal (it joins the open-modal count the moment it mounts), so once it is up the count includes the welcome itself: reading that as "another modal
 * is open" would close it the instant it appeared. `held` says it is already up, and while it is, the modal count is left out of the rule. A modal
 * another part of the app opens over it later does not close it either; the settings opening, a connection or a choice still do.
 */
export function welcomeOpenOf(status: AccountStatus, context: { settingsOpen: boolean; anyModalOpen: boolean; held: boolean }): boolean {
  return onboardingShouldOpen(status, { settingsOpen: context.settingsOpen, anyModalOpen: context.anyModalOpen && !context.held });
}

function useWelcomeOpen(): boolean {
  const settingsOpen = useAppStore((s) => s.settingsOpen);
  const anyModalOpen = useAnyModalOpen();
  const { status } = useAccountStatus();
  const [held, setHeld] = useState(false);
  const open = welcomeOpenOf(status, { settingsOpen, anyModalOpen, held });
  if (open !== held) setHeld(open);
  return open;
}

/**
 * Connecting is followed from the welcome and the settings it opens: the account coming up is `noteConnected`; the settings closing
 * with nothing connected is `noteConnectAbandoned` (the home and shell cards take over). A login that fails says so from the login button.
 */
function useConnectFollow(): void {
  const settingsOpen = useAppStore((s) => s.settingsOpen);
  const firstRun = useFirstRunStore((s) => s.firstRun);
  const { status } = useAccountStatus();
  const connected = status.image.state === "connected";
  const imageState = status.image.state;
  // A connection that comes up after this page load read "not connected" is the first connection, whichever way it was made (F1c).
  useEffect(() => { useFirstRunStore.getState().noteImageState(imageState); }, [imageState]);
  useEffect(() => {
    if (firstRun !== "connecting") return;
    const store = useFirstRunStore.getState();
    if (connected) store.noteConnected();
    else if (!settingsOpen) store.noteConnectAbandoned();
  }, [firstRun, connected, settingsOpen]);
}

// First-run welcome: two steps, connect an AI account and make a first image. There is no choice between ways of paying
// here. The account choices are ChatGPT and Grok; the API key choice is for development builds. State: store/firstRunStore.ts.
export function OnboardingPopup() {
  const { t } = useI18n();
  const open = useWelcomeOpen();
  useConnectFollow();

  // "Later" is the one answer that is remembered; Escape and a click outside hold for this page load only.
  const dismiss = () => useFirstRunStore.getState().skipForever();
  const hideForNow = () => useFirstRunStore.getState().skipSession();
  const choose = () => {
    useFirstRunStore.getState().startConnecting();
    openAccountSettings("connections");
  };
  // The home screen's "account needed" card stands aside while this is up: both ask for the same account, so one of them is enough.
  useEffect(() => {
    setOnboardingVisible(open);
    return () => setOnboardingVisible(false);
  }, [open]);

  if (!open) return null;

  // Escape and a press outside hold the welcome back for this page load; only "later" is remembered.
  return (
    <Modal open labelledBy="onboarding-title" describedBy="onboarding-lead" size="xl" purpose="info" onClose={() => hideForNow()}>
      <div className="onboarding">
        <section className="onboarding__intro">
          <BrandMark className="onboarding__mark" />
          <h2 id="onboarding-title" className="onboarding__title">{t("onboarding.title")}</h2>
          <InfoTip label={t("onboarding.title")} describedById="onboarding-lead">{t("onboarding.lead")}</InfoTip>
          <ol className="onboarding__steps" aria-label={t("onboarding.stepsLabel")}>
            <Step num={1} current title={t("onboarding.steps.signIn.title")} hint={t("onboarding.steps.signIn.hint")} />
            <Step num={2} title={t("onboarding.steps.firstImage.title")} hint={t("onboarding.steps.firstImage.hint")} />
          </ol>
        </section>
        <section className="onboarding__pick">
          <div className="onboarding__choices">
            <div role="group" aria-labelledby="onboarding-account-choices">
              <h3 id="onboarding-account-choices" className="onboarding__choice-body">{t("onboarding.accountChoices")}</h3>
              <Choice
                primary
                title={t("onboarding.choices.chatgpt.title")}
                body={t("onboarding.choices.chatgpt.body")}
                badge={t("onboarding.recommended")}
                onChoose={choose}
              />
              <Choice title={t("onboarding.choices.grok.title")} body={t("onboarding.choices.grok.body")} onChoose={choose} />
            </div>
            {IS_DEV_UI ? <Choice title={t("onboarding.choices.apiKey.title")} body={t("onboarding.choices.apiKey.body")} onChoose={choose} /> : null}
          </div>
          <p className="onboarding__choice-body">{t("onboarding.limitPromise")}</p>
          <div className="onboarding__footer">
            <InfoTip label={t("onboarding.steps.signIn.title")}>{t("onboarding.privacy")}</InfoTip>
            <Button onClick={dismiss}>{t("onboarding.skip")}</Button>
          </div>
        </section>
      </div>
    </Modal>
  );
}
