import { useI18n } from "../../i18n";
import { homeText } from "../../i18n/uiHome";
import { openAccountSettings } from "../../lib/settingsFocus";
import { useAppStore } from "../../store/useAppStore";
import type { GenerateItem } from "../../types";
import { Badge, Button, StatusNote } from "../ui";
import { openPhotoPicker } from "./StylesPhotoRow";
import { StylesResultActions } from "./StylesResultActions";
import { useStylesGuard, type StylesGuard } from "./stylesGuard";

interface StylesActionBarProps {
  readonly hasPhoto: boolean;
  readonly running: boolean;
  readonly canApply: boolean;
  readonly result: GenerateItem | null;
  readonly onApply: () => void;
}

/** The notice before the run, in words: why the button is not "put a style on" and what the one button in its place does. */
function GuardNotice({ guard }: { readonly guard: Exclude<StylesGuard, "clear"> }) {
  const { locale } = useI18n();
  const word = (key: "stylesConnectTitle" | "stylesConnectBody" | "stylesCreditTitle" | "stylesCreditBody") => homeText(locale, key);
  const connect = guard === "connect";
  return (
    <StatusNote tone="info" className="styles-studio__guard" data-guard={guard} title={word(connect ? "stylesConnectTitle" : "stylesCreditTitle")}>
      {word(connect ? "stylesConnectBody" : "stylesCreditBody")}
    </StatusNote>
  );
}

/** Who pays for the run, right above the button. */
function PayerChip({ credits }: { readonly credits: boolean }) {
  const { locale } = useI18n();
  const label = homeText(locale, credits ? "stylesPayerCredits" : "stylesPayerAccount");
  return (
    <p className="styles-studio__payer" data-testid="style-payer">
      <span className="styles-studio__payer-label">{homeText(locale, "stylesPayerLabel")}</span>
      <Badge label={label} />
    </p>
  );
}

/**
 * The screen's one button. With no photo it adds one; with a photo and nothing in the way it puts the style on; when something is in the way
 * (the guard) the same place holds the one action that clears it ("connect an account", "switch to my account's model") and nothing runs.
 * The picked candidate's actions sit above it; the payer chip sits directly over it.
 */
export function StylesActionBar({ hasPhoto, running, canApply, result, onApply }: StylesActionBarProps) {
  const { t, locale } = useI18n();
  const { guard, paidByCredits, switchToOwnAccount } = useStylesGuard();
  if (!hasPhoto) {
    return <div className="styles-studio__actions"><Button variant="primary" size="lg" className="styles-studio__primary" onClick={openPhotoPicker}>{t("styles.addPhoto")}</Button></div>;
  }
  const switchAccount = () => {
    switchToOwnAccount();
    useAppStore.getState().showToast(homeText(locale, "stylesCreditChanged"));
  };
  return (
    <div className="styles-studio__action-group">
      {result ? (
        <>
          <StylesResultActions item={result} />
          <p className="styles-studio__saved-hint">{t("assetGen.savedHint")}</p>
        </>
      ) : null}
      {guard === "clear" ? null : <GuardNotice guard={guard} />}
      <PayerChip credits={paidByCredits} />
      <div className="styles-studio__actions">
        {guard === "connect" ? (
          <Button variant="primary" size="lg" className="styles-studio__primary" data-testid="style-connect" onClick={() => openAccountSettings("connections")}>
            {homeText(locale, "stylesConnectAction")}
          </Button>
        ) : guard === "creditModel" ? (
          <Button variant="primary" size="lg" className="styles-studio__primary" data-testid="style-switch-account" onClick={switchAccount}>
            {homeText(locale, "stylesCreditAction")}
          </Button>
        ) : (
          <Button variant="primary" size="lg" className="styles-studio__primary" data-testid="style-apply" disabled={running || !canApply} onClick={onApply}>
            {result ? t("styles.again") : t("styles.apply")}
          </Button>
        )}
      </div>
    </div>
  );
}
