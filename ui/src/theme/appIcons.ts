import { createElement, type ReactElement } from "react";
import type { IconRegistry } from "@astryxdesign/core/Icon";
import { phosphorPaths, type PhosphorName } from "../components/icons/phosphorPaths";

// astryx semantic icon names -> the app's own Phosphor glyph paths.
// Plain .ts with createElement and the pure path table only: `astryx theme build` loads this file through jiti with the
// classic JSX runtime, so it must not import any .tsx (MenuIcons.tsx / PhosphorIcon.tsx use JSX and would throw
// "React is not defined" at theme-build time).
// Names the app has no glyph for (calendar, clock, upload, funnel, eyeSlash, ...) are left out; because the theme extends
// neutral, the generated module merges {...neutral icons (lucide), ...this registry}, so those names stay lucide. The adopted components (menu, tooltip, palette, empty state, kbd) read close, chevron*, check, search,
// moreHorizontal. 1em box: astryx sizes registry artwork by font-size.
const glyph = (name: PhosphorName): ReactElement =>
  createElement("svg", {
    width: "1em", height: "1em", viewBox: "0 0 256 256", fill: "currentColor", "aria-hidden": true, focusable: false,
  }, createElement("path", { d: phosphorPaths[name].regular }));

export const appIconRegistry: Partial<IconRegistry> = {
  close: glyph("x"),
  chevronDown: glyph("caret-down"),
  chevronLeft: glyph("caret-left"),
  chevronRight: glyph("caret-right"),
  check: glyph("check"),
  info: glyph("info"),
  search: glyph("magnifying-glass"),
  moreHorizontal: glyph("dots-three"),
  copy: glyph("copy"),
  arrowUp: glyph("arrow-up"),
  menu: glyph("list"),
  stop: glyph("square"),
};
