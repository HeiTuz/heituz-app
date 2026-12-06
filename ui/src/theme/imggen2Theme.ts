// The HeiTuz theme for astryx, derived one way from the app's own tokens.
//
// Rule: every colour value is ONE string, `var(--app-token)`. No light/dark pair and no colour literal here. The app owns
// light versus dark (html[data-theme]); astryx only follows through the cascade, so `built/` carries no colour literal at all
// (tests/astryx-theme-contract.test.ts). Shape tokens (radius, control height, motion) are the astryx side of the form
// language and do not change any app token: the app keeps its own sizes until its screens move.
//
// Extends the built neutral theme so component style overrides and layout tokens stay inherited.
//
// Status roles (info/success/warning/error) point at `--state-*` semantic tokens (styles/state-tokens.css). Their values are
// greys and live in that file only; nothing here carries a hue.
//
// `built/` is generated: `npm --prefix ui run theme:build`, and `theme:check` fails when it drifts from this file.
import { defineTheme } from "@astryxdesign/core/theme";
import type { TokenName, TokenValue } from "@astryxdesign/core/theme";
import { neutralTheme } from "@astryxdesign/theme-neutral/built";
import { appIconRegistry } from "./appIcons";

type Tokens = Partial<Record<TokenName, TokenValue>>;
const v = (name: string) => `var(--${name})`;

/** The ten palette families astryx ships as background/border/icon/text roles. All collapse to gray. */
const HUES = ["red", "orange", "yellow", "green", "teal", "cyan", "blue", "purple", "pink", "gray"] as const;
const hueRoles: Record<string, string> = {};
for (const h of HUES) {
  hueRoles[`--color-background-${h}`] = v("surface-3");
  hueRoles[`--color-border-${h}`] = v("border-strong");
  hueRoles[`--color-icon-${h}`] = v("text-muted");
  hueRoles[`--color-text-${h}`] = v("text");
}

/** Data-visualisation scales. astryx components we adopt do not draw charts, so these only have to be achromatic. */
const dataRoles: Record<string, string> = {};
const RAMP = ["surface-3", "border-strong", "text-faint", "text-muted", "text-dim"] as const; // light -> dark-ish steps
for (const fam of ["blue", "gray", "orange", "pink", "purple", "red", "shamrock", "teal", "yellow"]) {
  RAMP.forEach((tok, i) => {
    dataRoles[`--color-data-${fam}-${i + 1}`] = v(tok);
  });
}
const CATEGORICAL = ["blue", "brown", "cyan", "green", "indigo", "orange", "pink", "purple", "red", "teal"];
CATEGORICAL.forEach((c, i) => {
  dataRoles[`--color-data-categorical-${c}`] = v(RAMP[i % RAMP.length]);
});
dataRoles["--color-data-neutral"] = v("text-faint");

/** Four statuses. Fill, pale fill, text-on-surface role, content-on-fill, content-on-pale-fill. */
const statusRoles: Record<string, string> = {};
for (const s of ["info", "success", "warning", "error"]) {
  statusRoles[`--color-${s}`] = v(`state-${s}`);
  statusRoles[`--color-${s}-muted`] = v(`state-${s}-muted`);
  statusRoles[`--color-on-${s}`] = v(`state-on-${s}`);
  statusRoles[`--color-text-${s}`] = v(`state-${s}-text`);
  statusRoles[`--color-on-${s}-muted`] = v(`state-${s}-text`);
  statusRoles[`--color-icon-${s}`] = v(`state-${s}-text`);
  statusRoles[`--color-border-${s}`] = v(`state-${s}-text`);
}

const syntaxRoles: Record<string, string> = {
  "--color-syntax-keyword": v("text"),
  "--color-syntax-type": v("text"),
  "--color-syntax-tag": v("text"),
  "--color-syntax-function": v("text"),
  "--color-syntax-property": v("text"),
  "--color-syntax-attribute": v("text"),
  "--color-syntax-variable": v("text"),
  "--color-syntax-string": v("text-dim"),
  "--color-syntax-number": v("text-dim"),
  "--color-syntax-constant": v("text-dim"),
  "--color-syntax-comment": v("text-muted"),
  "--color-syntax-punctuation": v("text-muted"),
  "--color-syntax-operator": v("text-muted"),
  "--color-syntax-background": v("surface-2"),
  "--color-syntax-added": v("tint-08"),
  "--color-syntax-removed": v("tint-12"),
  "--color-syntax-diff-header": v("surface-2"),
};

const colorRoles: Record<string, string> = {
  "--color-background-surface": v("surface"),
  "--color-background-body": v("bg"),
  "--color-background-card": v("surface"),
  "--color-background-popover": v("surface-2"),
  "--color-background-muted": v("surface-2"),
  "--color-background-inverted": v("text"),
  "--color-background-error-inverted": v("text"),

  "--color-accent": v("accent"),
  "--color-accent-muted": v("accent-soft"),
  "--color-on-accent": v("accent-ink"),
  "--color-text-accent": v("accent"),
  "--color-icon-accent": v("accent"),

  "--color-neutral": v("tint-08"),
  "--color-overlay": v("scrim"),
  "--color-overlay-hover": v("tint-06"),
  "--color-overlay-pressed": v("tint-12"),
  "--color-tint-hover": v("text"),

  "--color-text-primary": v("text"),
  "--color-text-secondary": v("text-dim"),
  "--color-text-disabled": v("text-faint"),
  "--color-icon-primary": v("text"),
  "--color-icon-secondary": v("text-muted"),
  "--color-icon-disabled": v("text-faint"),
  // Fixed content colours: do not flip with the theme (styles/state-tokens.css).
  "--color-on-dark": v("on-dark"),
  "--color-on-light": v("on-light"),

  "--color-border": v("border"),
  // Emphasised edges (unchecked indicators, switch and progress tracks, outlined controls) follow the control edge,
  // which is its own grey (3:1 against every surface), apart from --border.
  "--color-border-emphasized": v("control-edge"),
  "--color-skeleton": v("surface-3"),
  "--color-track": v("surface-3"),
  "--color-shadow": v("shadow-soft"),
};

const shadowRoles: Record<string, string> = {
  "--shadow-low": "0 1px 2px var(--shadow-soft)",
  "--shadow-med": "0 2px 8px var(--shadow-soft), 0 1px 2px var(--shadow-soft)",
  "--shadow-high": "0 8px 24px var(--shadow-strong), 0 2px 6px var(--shadow-soft)",
  "--shadow-inset-hover": "inset 0 0 0 2px var(--tint-16)",
  "--shadow-inset-selected": "inset 0 0 0 2px var(--text)",
  "--shadow-inset-success": "inset 0 0 0 2px var(--tint-32)",
  "--shadow-inset-warning": "inset 0 0 0 2px var(--tint-32)",
  "--shadow-inset-error": "inset 0 0 0 2px var(--text)",
};

/** App type ladder 11/12/13/14/16/18/20/26 (px). astryx's own 14px base is not followed. */
const typeRoles: Record<string, string> = {
  "--font-family-body": v("font"),
  "--font-family-heading": v("font-display"),
  "--font-family-code": v("mono"),
  "--font-size-4xs": v("fs-caption"),
  "--font-size-3xs": v("fs-caption"),
  "--font-size-2xs": v("fs-caption"),
  "--font-size-xs": v("fs-caption"),
  "--font-size-sm": v("fs-small"),
  "--font-size-base": v("fs-body"),
  "--font-size-lg": v("fs-body-lg"),
  "--font-size-xl": v("fs-heading-sm"),
  "--font-size-2xl": v("fs-heading"),
  "--font-size-3xl": v("fs-title"),
  "--font-size-4xl": v("fs-title-lg"),
  "--font-size-5xl": v("fs-title-lg"),
};

/**
 * Form language: control height 28/32/36, radius inner 6 / control 10 / card 12 / large surface 20, motion 120/180/240 ms.
 * Only the astryx tokens carry the new values. `--control-h-lg` stays 40 in the app, so the large control is a literal 36px here
 * until the app token moves; then it becomes var(--control-h-lg) and `theme:build` is run again.
 */
const shapeRoles: Record<string, string> = {
  "--radius-inner": v("r-sm"),
  "--radius-element": v("r-lg"),
  "--radius-container": v("r-xl"),
  "--radius-page": v("r-3xl"),
  "--radius-chat": v("r-3xl"),
  "--radius-full": v("r-pill"),
  "--size-element-sm": v("control-h-sm"),
  "--size-element-md": v("control-h"),
  "--size-element-lg": v("control-h-lg"),
  "--focus-outline-color": v("focus-ring-strong"),
  "--focus-outline-width": "2px",
  "--focus-outline-offset": "2px",
};

/**
 * Status variants of the adopted components. astryx already paints each status from the `--color-{status}*` roles above, so the
 * hue itself reaches the app through `--state-*` and moves with that file. What the roles cannot carry is a signal that is not
 * a hue (WCAG 1.4.1), so the greys have something to rely on: a banner states error with a 2px bar, warning with a dotted
 * edge, success with a plain 1px edge; a toast error carries the bar; a status badge is a pale pill in the status text colour
 * instead of a solid fill (a solid fill would read as a selected, inverted chip once the hues are grey); a spinner uses the busy
 * tone. StatusDot (its plate is the status icon role), ProgressBar fills and the Indicator family already resolve to `--state-*`
 * or to `--color-border-emphasized` (the control edge) and need no component rule.
 */
const stateVariants = {
  banner: {
    "status:error": { borderInlineStart: "2px solid var(--state-error-text)" },
    "status:warning": { border: "1px dotted var(--control-edge)" },
    "status:success": { border: "1px solid var(--border)" },
  },
  toast: { "type:error": { borderInlineStart: "2px solid var(--state-error-text)" } },
  badge: Object.fromEntries(
    ["info", "success", "warning", "error"].map((s) => [`variant:${s}`, { backgroundColor: v(`state-${s}-muted`), color: v(`state-${s}-text`) }]),
  ),
  spinner: { base: { "--spinner-color": v("state-busy") } },
};

export const imggen2Theme = defineTheme({
  name: "imggen2",
  extends: neutralTheme,
  icons: appIconRegistry,
  // neutral ships one deprecated local token that is a blue literal; keep the name, point it at the app ink.
  localTokens: { "--astryx-theme-neutral-color-status-fill-accent": v("text") },
  motion: { fast: 120, medium: 180, slow: 240, ratio: 0.75 },
  // neutral lifts text-secondary with a light-dark() literal on five selected/track surfaces: restate with the app token.
  components: {
    ...stateVariants,
    item: { selected: { "--color-text-secondary": v("text-dim") } },
    "tree-list-item": { selected: { "--color-text-secondary": v("text-dim") } },
    "file-input": { "mode:dropzone": { "--color-text-secondary": v("text-dim") } },
    citation: { "variant:number": { "--color-text-secondary": v("text-dim") } },
    "segmented-control-item": { base: { "--color-text-secondary": v("text-dim") } },
  },
  // neutral re-emits its type scale (Figtree, 16px base) for coarse pointers below 1024px. A later rule restates the
  // app's own family and ladder so phones keep JetBrains Mono at 13px.
  adaptations: {
    rules: [{ when: { pointer: "coarse", width: { below: "lg" } }, value: { tokens: typeRoles } }],
  },
  tokens: {
    ...colorRoles,
    ...hueRoles,
    ...dataRoles,
    ...statusRoles,
    ...syntaxRoles,
    ...shadowRoles,
    ...typeRoles,
    ...shapeRoles,
  } as Tokens,
});
