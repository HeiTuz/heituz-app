import type { ReactNode } from "react";
import { Button as AstryxButton, type ButtonProps as AstryxButtonProps } from "@astryxdesign/core/Button";
import { Hint } from "./Hint";
import { titleProps, useHintSupported } from "./anchorSupport";

/**
 * The app's button, on the astryx Button. Screens import this, never astryx.
 *
 * What the wrapper changes from astryx:
 * - `disabled` (the HTML name) becomes `isDisabled`, `type` defaults to "button".
 * - `title` is the hint. Where a hint can be shown (a hover and CSS anchor positioning) it is an astryx tooltip that mounts on the first hover or
 *   focus (see `Hint`), and the text is the button's `aria-description`. astryx's own `tooltip` prop is not used: it mounts a closed popover with the
 *   text and an `aria-describedby` into the page for every button from the first render. Elsewhere (phones, old browsers, the server) it stays the
 *   native `title` attribute.
 * - `label` is the accessible name and `children` the visible content when it is not the same text. A string `children` alone is enough:
 *   it is the label too. The name is always `label`: `aria-label` is not accepted (astryx sets its own from `label`, and two names would collide).
 * - A button that shows only an icon is an `IconButton`, not a `Button` without text: its `label` is the name and `title` the hint for sighted users.
 * - `className`, `id`, `data-testid` and every other attribute land on the root `<button>`.
 *
 * What astryx does that a test must know:
 * - a disabled button is `aria-disabled="true"`, not the `disabled` attribute: `toBeDisabled()` still passes, a `:disabled` selector does not
 *   (use `[aria-disabled="true"]`). It still receives clicks; astryx cancels them.
 * - every button holds an empty `<span role="status" aria-live="polite">` (the busy announcement). `getByRole("status")` therefore matches
 *   every button on the page: scope the query (P4 does this for the 19 existing uses), or give the status a name.
 * - `isLoading` sets `aria-busy` and `aria-disabled` and draws a `role="progressbar"` spinner inside the button.
 * - the sizes are sm 28, md 32 and lg 36. There is no touch size: a phone's 44px target is a screen rule on the button's own class (see
 *   `ui-astryx-adapt.css` for the astryx-drawn controls that already have one, and `settings-btn` in ui-settings.css for a button).
 */
type Passthrough = Omit<AstryxButtonProps, "label" | "children" | "isDisabled" | "tooltip" | "xstyle" | "isIconOnly" | "href" | "as" | "target" | "rel" | "clickAction" | "isInterruptible" | "elevation">;

export type ButtonProps = Passthrough & {
  /** Not accepted: the name is `label`. */
  "aria-label"?: never;
  disabled?: boolean;
  /** Shown as the hint on hover and focus. It is not the accessible name. */
  title?: string;
} & ({ label: string; children?: ReactNode } | { label?: undefined; children: string });

export type ButtonVariant = NonNullable<AstryxButtonProps["variant"]>;
export type ButtonSize = NonNullable<AstryxButtonProps["size"]>;

export function Button({ label, children, disabled, title, type = "button", ...rest }: ButtonProps) {
  const hinted = useHintSupported() && Boolean(title);
  const name = label ?? (children as string);
  const button = (
    <AstryxButton {...rest} {...titleProps(title, hinted)} type={type} label={name} isDisabled={disabled}>
      {label === undefined ? undefined : children}
    </AstryxButton>
  );
  return hinted ? <Hint content={title}>{button}</Hint> : button;
}
