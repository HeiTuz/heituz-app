import type { ReactNode } from "react";
import { Badge, Button, ClickableCard } from "../ui";
import { useI18n } from "../../i18n";
import { homeText, type HomeKey } from "../../i18n/uiHome";
import type { HomeAccountState } from "../../lib/homeAccountState";
import { navigateGuarded, type RouteTarget } from "../../lib/navigate";
import { PhosphorIcon } from "../icons/PhosphorIcon";
import type { PhosphorName } from "../icons/phosphorPaths";

interface CardSpec {
  readonly id: "create" | "agent" | "edit" | "styles";
  /** The card's test id, spelled out so the DOM contract finds it in the source. */
  readonly testId: "home-card-create" | "home-card-agent" | "home-card-edit" | "home-card-styles";
  readonly target: RouteTarget;
  readonly icon: PhosphorName;
  readonly title: HomeKey;
  readonly body: HomeKey;
  /** The accessible name when it is longer than the title ("New creation" for "Create"); the title is what is drawn. */
  readonly label?: HomeKey;
  /** A badge that tells what the card does not need: editing a photo needs no account. */
  readonly badge?: HomeKey;
}

/** The four ways to start, in the order the rail lists them. Create is the one the screen leads with once an image account is connected. */
const CARDS: readonly CardSpec[] = [
  { id: "create", testId: "home-card-create", target: "classic", icon: "image", title: "cardCreateTitle", body: "cardCreateBody", label: "cardCreateLabel" },
  { id: "agent", testId: "home-card-agent", target: "agent", icon: "orbit", title: "cardAgentTitle", body: "cardAgentBody" },
  { id: "edit", testId: "home-card-edit", target: "photo-edit", icon: "sliders-horizontal", title: "cardEditTitle", body: "cardEditBody", badge: "cardEditBadge" },
  { id: "styles", testId: "home-card-styles", target: "styles", icon: "circles-three", title: "cardStylesTitle", body: "cardStylesBody" },
];

interface ActionCardProps {
  readonly spec: CardSpec;
  readonly primary: boolean;
  readonly onOpen: () => void;
}

function ActionCard({ spec, primary, onOpen }: ActionCardProps) {
  const { locale } = useI18n();
  const word = (key: HomeKey): string => homeText(locale, key);
  const content: ReactNode = (
    <>
      <span className="home-card__icon" aria-hidden="true"><PhosphorIcon name={spec.icon} size={24} /></span>
      <span className="home-card__text">
        <strong className="home-card__title">{word(spec.title)}</strong>
        <span className="home-card__body">{word(spec.body)}</span>
      </span>
      {spec.badge ? <Badge className="home-card__badge" label={word(spec.badge)} /> : null}
    </>
  );
  return (
    <ClickableCard
      className={`home-card home-card--${spec.id}${spec.id === "create" ? " home-start" : ""}${primary ? " is-primary" : ""}`}
      label={word(spec.label ?? spec.title)}
      data-testid={spec.testId}
      onClick={onOpen}
      padding={4}
    >
      {content}
    </ClickableCard>
  );
}

/**
 * "What would you like to do?": the four ways to start as cards of one size, and the way to asset generation as a quiet link (it is not on the
 * rail). Exactly one first move reads as the main one: while no image account is connected the connect card above leads, so no card is marked;
 * once an account (or a key) is connected Create is. Every way out asks first where the screen left holds unapplied work (`navigateGuarded`).
 */
export function HomeActionCards({ state, onStart }: { readonly state: HomeAccountState; readonly onStart: () => void }) {
  const { locale } = useI18n();
  const go = (target: RouteTarget) => () => { void navigateGuarded(target); };
  const leadWithCreate = state.kind === "connected" || state.kind === "creditsOnly";
  return (
    <section className="home-what" aria-labelledby="home-what-title">
      <h2 id="home-what-title">{homeText(locale, "whatTitle")}</h2>
      <div className="home-what__grid">
        {CARDS.map((spec) => (
          <ActionCard key={spec.id} spec={spec} primary={leadWithCreate && spec.id === "create"} onOpen={spec.id === "create" ? onStart : go(spec.target)} />
        ))}
      </div>
      <p className="home-what__more">
        <Button variant="ghost" size="sm" className="home-what__asset-link" onClick={go("asset-gen")}>{homeText(locale, "assetGenLink")}</Button>
        <span className="home-what__asset-hint">{homeText(locale, "assetGenHint")}</span>
      </p>
    </section>
  );
}
