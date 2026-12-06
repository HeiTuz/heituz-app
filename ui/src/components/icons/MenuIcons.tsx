import type { ReactNode } from "react";
import { phosphorPaths, type PhosphorName, type PhosphorWeight } from "./phosphorPaths";

export type { PhosphorName, PhosphorWeight } from "./phosphorPaths";

export interface IconProps {
  readonly className?: string;
  readonly size?: number;
  readonly weight?: PhosphorWeight;
}

/** The control owns the accessible name; Phosphor paths use a filled 256-unit frame. */
export function IconFrame({ children, className, size = 18, weight = "regular" }: IconProps & { readonly children: ReactNode }) {
  return <svg className={className} width={size} height={size} viewBox="0 0 256 256"
    fill="currentColor" stroke="none" style={{ fill: "currentColor", stroke: "none" }} data-weight={weight}
    aria-hidden="true" focusable="false">{children}</svg>;
}

export function PhosphorIcon({ name, weight = "regular", ...props }: IconProps & { readonly name: PhosphorName }) {
  return <IconFrame {...props} weight={weight}><path d={phosphorPaths[name][weight]} /></IconFrame>;
}

const names = {
  close: "x",
  trash: "trash",
  plus: "plus",
  chevronDown: "caret-down",
  chevronUp: "caret-up",
  chevronLeft: "caret-left",
  chevronRight: "caret-right",
  play: "play",
  more: "dots-three",
  workflow: "flow-arrow",
  reference: "image-square",
  sliders: "sliders-horizontal",
  settings: "gear-six",
} as const satisfies Record<string, PhosphorName>;

export function MenuIcon({ name, ...props }: IconProps & { readonly name: keyof typeof names }) {
  return <PhosphorIcon name={names[name]} {...props} />;
}
