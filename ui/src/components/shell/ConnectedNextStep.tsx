import { useI18n } from "../../i18n";
import { uiFirstRunAnotherAccount, uiFirstRunConnectedTitle, uiFirstRunFirstImage } from "../../i18n/uiFirstRun";
import { navigateTo } from "../../lib/navigate";
import { openAccountSettings } from "../../lib/settingsFocus";
import { useFirstRunStore } from "../../store/firstRunStore";
import { requestPromptFocus } from "../../store/promptFocus";

/**
 * What follows a first connection: the page load saw the first-run welcome go from "connecting" to "connected", so the person is told
 * the account is ready and offered the next thing, once. [Make your first image] closes the settings if they are open, goes to the
 * create form and puts the cursor in the prompt; [Connect another account] opens the connection block. Using either ends the card
 * for this session. Nothing is stored: a new page load, or a connection that was there already, shows nothing.
 */
export function ConnectedNextStep() {
  const { locale } = useI18n();
  const connectedNow = useFirstRunStore((s) => s.firstRun === "connected" && !s.nextStepDone);
  if (!connectedNow) return null;
  const finish = () => useFirstRunStore.getState().finishNextStep();
  const firstImage = () => {
    finish();
    navigateTo("classic");
    requestPromptFocus();
  };
  const another = () => {
    finish();
    openAccountSettings("connections");
  };
  return (
    <section className="home-connect" aria-labelledby="connected-next-step-title" data-testid="connected-next-step">
      <div className="home-connect__card">
        <div className="home-connect__lead">
          <span id="connected-next-step-title" className="home-connect__title">{uiFirstRunConnectedTitle[locale]}</span>
        </div>
        <div className="home-connect__actions">
          <button type="button" className="home-connect__action" onClick={firstImage}>{uiFirstRunFirstImage[locale]}</button>
          <button type="button" className="home-connect__link" onClick={another}>{uiFirstRunAnotherAccount[locale]}</button>
        </div>
      </div>
    </section>
  );
}
