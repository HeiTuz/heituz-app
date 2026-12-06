# HeiTuz Design System

Living reference for the visual system. Update this file whenever tokens,
scales, or policies change.

## Product profile

```
DESIGN_VARIANCE: 3
MOTION_INTENSITY: 2
Product density: D5 base, one step looser on the entry layers (table below)
```

HeiTuz is a repeated-expert creative tool. D5 density prioritizes information density and scan speed over decorative
whitespace. Liquid Editorial or marketing-style composition is out of scope. Density is not one number across the app: the
layers a person passes through before they run something are looser, the layers where they work for a long time are tight.

### Density by layer

| Layer | Screens | Intended control height | Spacing | What the code does now |
|-------|---------|-------------------------|---------|------------------------|
| Entry | Home, Styles, Agent | `size="lg"`, `--control-h-lg` (36px) | wide (`--sp-3` to `--sp-5`) | Agent: `agent-workspace.css` composer controls and the Styles action bar (`StylesActionBar`, `size="lg"`) are lg. Home: no rule uses a `--control-h*` token, so its control height is **not measured** |
| Create | Create form (`create-workspace`), asset generation | `--control-h` (32px), advanced options folded; a first run shows the model row, the prompt, Generate and attach only | medium | Generate is lg (`ui-create.css`, `.create-workspace .generate-btn`); `assetgen-workspace.css` mixes sm and lg; the other fields' height is not measured |
| Edit and workflow | Photo edit, retouch, segment edit, node canvas, template setup | `--control-h-sm` and `--control-h` (28 and 32px), D5 | tight (`--sp-1` to `--sp-3`) | `segment-edit.css`, `template-setup.css` and the node toolbar use sm and md; `ui-form.css` and `control-shapes.css` carry both sm and lg variants for the dialogs and sliders |
| Dialogs | Run plan, metadata restore, prompt detail, provider readiness, log detail | `size="lg"` actions | medium | `DialogActions`, `MetadataRestoreDialog`, `PromptDetailModal`, `ProviderReadinessPopup` and `GenerationLogDetailModal` pass `size="lg"` |

A column that says "not measured" is a gap, not a decision: a layer's real control heights are checked with the capture
tooling (`scripts/ui/capture-baseline.mjs`) before this table is called final. The P6 pass did not measure those cells
(Home's control height, the Create form's other fields), so they stay marked "not measured" and the table is final only for
the cells that carry a measured statement.

## Color tokens

Theme direction: the default theme is **light**. A fresh install, `index.html` and `useTheme` all start on it
(`localStorage["imggen2.themeMode"]` is `light`, `dark` or `system`; unset means `light`). `:root` holds the dark values and
`:root[data-theme="light"]` the light ones. Both themes are written to `<html data-theme>` explicitly (`light` or `dark`),
because the astryx root Theme writes the same attribute and the two must not disagree; the stylesheets only match
`data-theme="light"`, so dark still renders from `:root`.

The values below are the ones in `ui/src/index.css` (runtime CSS is authoritative; `tests/ui-color-token-contract.test.ts`
pins the structure).

### Surfaces

| Token | Dark | Light | Role |
|-------|------|-------|------|
| `--bg` | `#0b0b0b` | `#fafafa` | Page background |
| `--surface` | `#141414` | `#ffffff` | Card/panel background |
| `--surface-2` | `#1d1d1d` | `#f3f3f3` | Raised surface |
| `--surface-3` | `#272727` | `#e9e9e9` | Tertiary surface |
| `--paper` | `#161616` | `#ffffff` | Canvas blank sheet |
| `--paper-edge` | `#1e1e1e` | `#fafafa` | Canvas sheet edge gradient |

### Text

| Token | Dark | Light | Role |
|-------|------|-------|------|
| `--text` | `#f4f4f4` | `#252525` | Primary |
| `--text-dim` | `#b7b7b7` | `#494949` | Secondary |
| `--text-muted` | `#919191` | `#666666` | Tertiary |
| `--text-faint` | `#565656` | `#787878` | Disabled/hint |

### State colors

The interface is monochrome: no status is told by hue. The status tokens are greys, defined once in `ui/src/styles/state-tokens.css`.

| Token | Value | Usage |
|-------|-------|-------|
| `--state-error`, `--state-warning` | `--text` | Error, danger, warning: the ink; the bar tells them apart (solid for an error, dotted for a warning) |
| `--state-success`, `--state-info` | `--text-dim` | Done, info: the dim ink |
| `--state-selected-bg`, `--state-selected-ink` | `--accent-soft`, `--accent-bright` | A selected row or toggle |
| `--control-edge` | `#747474` dark, `#808080` light | The one grey that holds 3:1 on every surface |

Each also has `-muted`, `-text` and `--state-on-*` forms, plus `--on-dark` and `--on-light` for fixed content colours. The theme
file only points at these names, so a value change needs no theme rebuild. What tells states apart is the icon, the word, the bar,
the weight and the pattern (`tests/ui-state-signal-contract.test.ts`). The few places where colour is the information (R/G/B
channels, cleanup keep/remove) take `--fx-*` from `functional-color.css`, the only place a stylesheet holds a hue.

Deleted aliases: `--danger`, `--error`, `--success`, `--warn`, `--warning`,
`--info`, `--bg-primary`, `--bg-raised`, `--shadow`, `--agent-rail-ring`,
`--text-primary`, `--text-secondary`, `--red`, `--amber`, `--green`, `--blue`, `--control-bg-hover`, `--surface-hover`,
`--surface-raised`, `--surface-4`, `--font-ui`, `--font-mono`. Use the
canonical token names above.

### Borders and controls

| Token | Dark | Light | Role |
|-------|------|-------|------|
| `--border` | `#272727` | `#dedede` | Default border |
| `--border-strong` | `#3e3e3e` | `#a7a7a7` | Emphasized border |
| `--hairline` | `rgba(255,255,255,0.16)` | `#d8d8d8` | Subtle divider |
| `--control-bg` | `rgba(255,255,255,0.03)` | `#f4f4f4` | Control fill |
| `--control-hover` | `rgba(255,255,255,0.08)` | `#ebebeb` | Control hover |
| `--accent` | `#f0f0f0` | `#252525` | Primary action |
| `--focus-ring` | `var(--text)` | `var(--text)` | Focus indicator |
| `--focus-ring-strong` | `var(--text)` | `var(--text)` | Keyboard focus outline (global `:focus-visible`, 2px, offset 2px) |

### Decorative

| Token | Role |
|-------|------|
| `--glass`, `--glass-line` | Frosted glass overlay and its edge |
| `--skeleton-shimmer` | Loading skeleton animation gradient |

## Brand mark

The mark is the black rabbit head from the HeiTuz profile drawing (`assets/brand/mark.svg`, one path traced from `heituzz-profile.jpg`): a folded left ear, a standing right ear, narrowed eyes, a small smile and two whiskers each side. Whether it becomes the final logo is a user decision. It is flat and single-colour: the glyph takes the surrounding text colour in the UI, and sits black on a white tile where an app icon is needed. The macOS menubar template drops the whiskers so the head reads at 16-22pt.

There is one source file. Everything else is generated from it, so replacing the logo means replacing `assets/brand/mark.svg` (one `<path>`, `fill="currentColor"`, any square-ish `viewBox`) and running `node scripts/sync-brand.mjs`.

| Output | Produced by | Use |
|--------|-------------|-----|
| `assets/brand/mark.svg` | the source | UI mask via `BrandMark`, macOS menubar template icon |
| `ui/public/brand-mark.svg`, `ui/public/favicon.svg`, `ui/public/apple-touch-icon.png`, `ui/src/lib/brandMarkPath.ts`, `desktop/pages/brand-mark.svg` | `scripts/sync-brand.mjs` (committed; `--check` fails on drift) | Web favicon and touch icon, attention badge, loading and tray pages |
| `desktop/build/icon.png`, `icon.ico`, `tray*.png/.ico`, `tray*Template*.png` | `desktop/scripts/make-icons.mjs` (gitignored; also run by electron-builder's `beforeBuild`) | App, window, Windows and Linux tray, macOS menubar |

Rules: do not recolour, outline or add effects to the flat mark. Keep clear space of at least half the mark width. `tests/rebrand-contract.test.ts` fails when an image from the upstream project's brand returns.

## Typography

### Font stacks

| Token | Stack |
|-------|-------|
| `--font` | "JetBrains Mono", "Pretendard Variable", system-ui, monospace |
| `--font-display` | "JetBrains Mono", "Pretendard Variable", system-ui, monospace |
| `--mono` | "JetBrains Mono", "SF Mono", Menlo, monospace |

All three tokens are JetBrains Mono (an owner decision; `ui/e2e/studio-english-layout.spec.ts` and
`ui/e2e/photo-english-layout.spec.ts` assert it). JetBrains Mono is the only face that ships: three `@font-face` weights
(`ui/src/styles/jetbrains-mono.css`, files in `ui/public/fonts/`). Pretendard Variable is **not bundled**: no `@font-face` and no
file exist for it, so Korean text uses it only on a machine that has it installed and otherwise falls to the system UI face.
Bundling a Korean face is an open owner decision. The Clash Display, Satoshi and IBM Plex Mono `@font-face` blocks and their woff2
files were unused and were removed in P6 (A1, `12094b64`; `ui/public/fonts/` now holds only the three JetBrains Mono files and their licence). The astryx theme maps its body, heading and code families to these three
tokens (and restates them for coarse pointers, where astryx would otherwise switch to Figtree).

### Rules

- **Letter spacing must be 0.** No negative letter-spacing anywhere.
- **No viewport-scaled font-size.** Use stepped media-query ladders instead.
- Mono is for status chips, aspect ratios, resolutions, shortcuts, token
  counts, IDs. Human-language labels use `--font`.

### Type ladders (Home hero)

| Selector | <=480 | <=1024 | <=1279 | >=1280 |
|----------|-------|--------|--------|--------|
| `.home-hero__mark` | 100px | 125px | 150px | 176px |
| `.home-hero__title` | 28px | - | 30px | 34px |
| `.home-workspace h2` | - | - | 22px | 26px |
| `.assets-tile__glyph` | 40px | 52px (<=768) | 64px | 72px |

## Form language

The astryx neutral form language on top of the app's own tokens (source: the overhaul plan v2, section 2.1). Values are the app
tokens in `ui/src/index.css`; the astryx theme maps to them and never holds a number of its own.

| Element | Value | Token or component |
|---------|-------|--------------------|
| Control height | 28 / 32 / **36** px, padding 8 and 12 | `--control-h-sm`, `--control-h`, `--control-h-lg`, `--control-pad-x` |
| Control radius | 10px | `--r-lg` (buttons, inputs, selects, `[role=button]`) |
| Card and panel | 12px radius, 1px border; dark theme separates by surface step | `--r-xl`, `--border`, `--surface*` |
| Inner element | 6px | `--r-sm` |
| Large surface | 20px | `--r-3xl` |
| Hierarchy | screen head = title + supporting line + tool row; body text 13px on the D5 ladder | `--fs-body` |
| Motion | 120 / 180 / 240 ms, no bounce | MOTION_INTENSITY 2 |
| Empty state | EmptyState (title, description, action), Skeleton; loading, empty and error are three different states | `components/ui/feedback` |
| Navigation | SideNav (collapsed rail and sections), TabList | `components/ui` |
| Overlay | astryx Layer stacking (top layer) | `components/ui/overlay` |
| Status | Banner, Badge, StatusDot with an icon and a word, in grey | `--state-*`, `state-marks.css` |

The table says what a new screen follows. Rows in the code that predate it keep their token until a row-by-row change moves them
(see the radius contract above).

## CSS layers and the astryx boundary

The app uses the astryx design system (Meta, Beta, pinned to 0.7.15 with `@stylexjs/stylex` 0.19.2) behind a narrow boundary.
Screens use astryx through the wrappers in `ui/src/components/ui` (Button, IconButton, Menu, CommandPalette, Hint, Segmented,
SideNav, and the `feedback/`, `form/` and `overlay/` groups); this section is the contract that the connection keeps.

**Layer order** (line 1 of `ui/src/index.css`, `tests/ui-layer-order-contract.test.ts`):
`@layer reset, theme, base, app-base, astryx-base, astryx-theme, components, utilities;`. Tailwind fills theme, base,
components and utilities; astryx fills reset, astryx-base and astryx-theme; the app's own stylesheets are **unlayered**, so they
outrank every layer. `app-base` holds only the three global rules that used to be unlayered (the `*` reset, the shared control
text, the `:focus-visible` ring), values unchanged, and the prose neutralisation (`:where(h1…h6, p, small, code, pre)` set to
`inherit` for the properties the astryx theme would otherwise paint: line-height, color, font-size, font-family, font-weight).
Unlayered they would flatten astryx component padding and font. The built stylesheet does not start with that statement (Tailwind
emits `@layer properties` first), so the contract judges the order of first appearance. New class-less or `:where()` rules that set
spacing, outline, font or radius must not be added outside the layer.

**Tokens flow one way.** The app's tokens (`index.css`, `styles/themes.css`, `styles/state-tokens.css`) are the only source.
`ui/src/theme/imggen2Theme.ts` maps every astryx colour role (173) to one `var(--app-token)`, plus font families, the type
ladder, radius, control height, focus and motion, and `npm --prefix ui run theme:build` writes `ui/src/theme/built/` (never
edit by hand; `theme:check` fails on drift). The generated files carry no colour literal. The astryx form language (control
28/32/36, radius inner 6 / control 10 / card 12 / large surface 20, motion 120/180/240 ms) lives in those astryx tokens only;
the app's own token values change on their own schedule.

**Boundary.** `@astryxdesign/*` and `@stylexjs/*` are imported only from `ui/src/theme/**` and `ui/src/components/ui/**`
(eslint `no-restricted-imports` plus `tests/astryx-boundary-contract.test.ts`). Screens import wrappers from
`components/ui`, never the package. `astryx init` and `astryx swizzle` are not run (they rewrite `AGENTS.md` and need the
StyleX compiler).

**Provider.** `ui/src/theme/AstryxHost.tsx` is static, imports no astryx code and wraps all three render paths of `main.tsx`
(connecting, sign-in, app). `AstryxProvider.tsx` (Theme, InternationalizationProvider, LayerProvider and the astryx CSS) is
loaded with `App` in the same `Promise.all`, so the sign-in entry chunk carries no astryx. astryx's root Theme erases
`data-theme` and `data-astryx-theme` when it unmounts, so once mounted it is never unmounted. Its mode is always the resolved
`light` or `dark`, never `system`. The astryx catalogs follow the app locale (ko→ko-KR, en, zh-Hans→zh-CN, zh-Hant→zh-TW).

**Chroma enforce.** The interface is monochrome. `tests/ui-monotone-contract.test.ts` counts chromatic colour literals per file with
`scripts/ui/count-chroma.py` (channel spread above 2, comments excluded; `ui/src`, `ui/index.html` and the whole `desktop` tree) and
requires an exact match with `tests/fixtures/contracts/chroma-inventory.json` (`{file: {count, kind}}`, kind functional,
user-content, analysis-overlay, chroma-key or app-icon; the one app-icon file is `desktop/scripts/make-icons.mjs`, whose update dot is
the icon's own colour). A digit-only hex of 3 or 4 digits inside a string is read as an issue number; `'#111827'` is a colour. The e2e
`ui-monotone-audit*.spec.ts` reads the computed colours of nine screens and four dialogs in the browser.

**State-signal inventory.** `tests/fixtures/contracts/state-signal-inventory.json` lists 108 status rules and the one thing that
tells each apart without a hue: `word` 36, `icon` 27, `destructive` 17, `shape` 14, `decor` 8, `dead` 5, `number` 1
(`tests/ui-state-signal-inventory-contract.test.ts`). `decor` means the rule is decoration and carries no status; `dead` means the
selector no longer matches any markup. P6 A2 removed 8 rows with the dead CSS they described (the ones the overhaul created); the 5 `dead` rows left predate it and are
reported as a follow-up, not deleted in this diff. The chroma inventory counts 33 literals in 9 files (unchanged from the P5 end, read again in F1).

**Inline error and warning lines** carry a drawn mark, not a hue (`ui/src/styles/state-marks.css`): a ring with "!" for an error, a
solid triangle with "!" for a warning. A new inline message class is added to that file's selector list and to the state-signal
inventory as `icon`.

## Radius scale

Eight steps, defined in `:root` only. No component or theme block may
redefine these values.

| Token | Value | Usage |
|-------|-------|-------|
| `--r-xs` | 4px | Inline badges, thumbnails |
| `--r-sm` | 6px | Buttons, inputs, small controls |
| `--r-md` | 8px | Cards, panels (cap for cards) |
| `--r-lg` | 10px | Modals, toasts, gallery |
| `--r-xl` | 12px | Large containers |
| `--r-2xl` | 16px | Overlays |
| `--r-3xl` | 20px | Full-page panels |
| `--r-pill` | 999px | Pills, chips, toggles |

What the contract enforces: `tests/ui-radius-scale-contract.test.ts` freezes **every** `border-radius` declaration by file and
selector against a token (420 rows in 15 shards under `tests/fixtures/contracts/radius-scale/`, counted by
`node scripts/ui/shard-manifests.mjs --counts`; P5 ended at 429 and P6 A2 deleted 9 rows with the dead CSS), and
`tests/ui-radius-scale-tokens-contract.test.ts` pins the eight values and one definition site. **No rule caps cards at
`--r-md`.** The code has both: among the rows whose selector contains `card` or `panel`, 13 use `--r-md`, 6 `--r-lg`, 6 `--r-xl`.
The form-language table sets cards and panels at `--r-xl` (12px) and controls at `--r-lg` (10px); the older "cards cap at 8px"
line is retired. Moving the remaining `--r-md` card rows to `--r-xl` is a manifest-plus-CSS change per row and is an open owner
decision, not part of P6.

## Gradients

Total budget: **34** gradient function calls (`tests/ui-gradient-manifest-contract.test.ts` pins the total and each category).

| Category | Count | Examples |
|----------|-------|----------|
| Functional | 20 | Checkerboard grids, alpha grids, coordinate grids, masks |
| State | 6 | Skeleton shimmer (1 token definition; 6 references are counted by the same test), progress ring |
| Scrim | 1 | Caption overlay or top scrim |
| Decorative | 7 | Body tint, message surfaces, skeleton text |

The manifest is split into one shard per owning bundle (`tests/fixtures/contracts/gradient-manifest/*.json`,
`scripts/ui/shard-manifests.mjs`). The gradient shards still total 14 rows after P6, the same as at its start.

Per-file decorative cap: 3. New gradients must be registered in the
manifest at `tests/ui-gradient-manifest-contract.test.ts`.

## Touch targets

Two minimums:

- **24px (WCAG 2.5.8 AA)**: all interactive elements.
- **44px hit area**: icon-only controls. Implemented via `::after`
  pseudo-element overlay or actual size increase.

Exemptions require documented rationale (density conflict, layout
constraint) and must still meet 24px AA.

### Units after the rem change (P6)

- Type, spacing and control-height tokens are rem: `--fs-*` from `0.6875rem` to `1.625rem`, `--sp-1` to `--sp-8` as
  `0.25rem` to `2rem`, `--control-h-sm`, `--control-h` and `--control-h-lg` as `1.75rem`, `2rem`, `2.25rem`, `--control-pad-x` as
  `0.75rem`. At a 16px root they equal the old pixel values exactly, so nothing moves at the default size. `--r-*` and `--lh-*` stay as
  they were (a radius is a shape; a line height already follows the font).
- The touch minimum is one token, `--touch-min: max(44px, 2.75rem)`. It grows with a larger root font and stops at 44px when the
  root is smaller, because a finger does not shrink with a font setting. The same floor applies to the two `agent-compact.css` inputs
  that must stay at 16px or more so iOS does not zoom (`max(16px, 1rem)`). A touch floor is written `var(--touch-min)` and never as a
  bare rem or a sum of `--sp-*` tokens: `calc(var(--sp-8) + var(--sp-3))` fell to 33px at a 75% root in R4.
- JS that mimics a size the CSS draws from the tokens multiplies it by `rootScale()` (`ui/src/lib/rootScale.ts`);
  `rootScaleFloor()` never goes below 1 and is for a clearance around boxes that a smaller root does not shrink.
- A rem literal times 16 is a multiple of 0.5, so a 16px root draws the old pixel value exactly; rounding is not used.
- A pixel value that equals a token (spacing 4/8/12/16/20/24/32, touch 44, control height 28/32/36 on a text-bearing control,
  a font size on the ladder) is written as the token. Values with no token (2, 6, 10, 14, 18 spacing; icon boxes; chip and dialog
  caps; the hero and empty-state display sizes) are a follow-up, because moving them needs a new token or a pixel change.
- **px-keep** (stay in pixels on purpose): the line ends in `/* px-keep: <reason> */`, and a missing reason fails the R5 contract.
  Seven remain, all tied to a JS mirror or a paired CSS width (`library-mobile-grid.css`, `top-strip.css`, `gallery-modal.css`).
  The permanent kinds are borders and outlines, shadows, radii, media and container queries, position offsets,
  negative margins that cancel a border, canvas and node coordinates, image and canvas size maths, screen points divided by
  `--chrome-zoom`, and everything in `desktop/pages` (separate Electron windows).
- A new pixel value that is not on the permanent list is a regression: `tests/ui-rem-ratchet-contract.test.ts` names it (spacing on the
  ladder, 44px sizes and ladder font sizes written as pixels, rem literals off the 0.5 grid, px-keep without a reason).
  `ui/e2e/ui-root-font-scale.spec.ts` checks the credit confirmation and the settings credit block at a 125% root.
- Not converted and not locked: spacing off the grid (2, 6, 10, 14, 18) and sizes with no token. Those are follow-ups.

## Motion

A global `prefers-reduced-motion` reset at `index.css` covers all
animations. MOTION_INTENSITY 2: subtle transitions only, no decorative
animation. Skeleton shimmer is the only repeating animation.

## Verification

### Composer contract (WP08)

Preserve the expert-tool V3/M2/D5 profile. `styles/composer-panes.css` owns the
paired editing surface; host allocation stays with sidebar/dock/sheet styles.
The enabled placeholder and identifying border use `--text-muted`, not decorative
hairlines or reduced placeholder opacity. Classic panes use `--r-md` for both
border radius and clipping, preventing disconnected corners. Home keeps its
effective `--r-xl` input radius. Focus tokens and disabled controls are unchanged.
The fixed mobile navigation uses opaque `--bg`, preventing underlying scrolling
text from bleeding into its labels; dimensions, safe areas and navigation stay.

Runtime CSS in `ui/src/index.css` is authoritative. The token tables above were rewritten from it in P1 and P5, so they match the
rendered values. Contrast evidence is scoped: the muted text pair is `--text-muted` on `--surface-2` (dark `#919191` on `#1d1d1d`,
light `#666666` on `#f3f3f3`), and nothing here certifies the whole application as WCAG-conformant. Earlier implementation
evidence is in `devlog/_fin/260905_production_readiness/084*`.

Render proof (wp7): 16/16 live Playwright checks passed at commit
`635723d7`. Verified: radius tokens, type ladders at 1280px and 320px,
paper/state color tokens in computed style, settings-workspace
background-image none, skeleton-shimmer token active.

### 캔버스 셸 검수 기준 (G6b, 2026-10-15)

StyleGallery의 `panel-layout`, `scroll-body-shell`, `frame` 계약을 읽고
이미지 편집 화면에 맞춰 적용했다. 원문 코드를 복사하지 않고 기존 토큰을 유지한다.
참고 정본은 내부 StyleGallery의 viewport-shell 패널 레이아웃 패턴,
`patterns/viewport-shell/scroll-body-shell.md`, `patterns/media-fit/frame.md`와
`quality/gates/layout.md`다.

셸은 상단 조작, 이미지와 보정 패널, 도구막대, 저장 상태 순서다.
보정 본문만 세로 스크롤하고 탭 묶음만 가로 스크롤한다. 스테이지는 확대·이동을
담당하며 `min-height:0`과 실제 영역 높이 측정으로 원본 비율을 보존한다.
주석 좌표의 기준 프레임은 이미지 크기 그대로 유지한다. 800px 이하에서는
보정 패널을 이미지 아래로 옮기고 모바일 내비게이션 공간을 남긴다.
DOM 순서와 초점 순서를 맞추며 캔버스 뒤 입력 조작은 편집 중 숨긴다.

검수는 1280×800, 960×600, 375×812에서 이미지·보정·저장 실패 상태와
키보드 접근, 넘침, 가려진 조작, 24px 미만 대상, 주요 조작 44px를 확인한다.
`consumer_reference: not_applicable` — 제품 배치 검수이며 StyleGallery 소비자
프로필이나 적합성 인증을 새로 만드는 작업은 아니다.

### 최종 화면 검수 (H, 2026-10-15)

### 보정 심화·부분 조정 (R8~R10, 2026-10-17)

색감 심화는 기존 접이식 `RetouchSection`, 밴드·존 선택 칩과 슬라이더를 재사용한다.
추가 탭은 기존 탭 스크롤 영역에 놓고 본문 스크롤 소유권을 유지한다.
부분 조정 핸들은 44px 조작 영역 안에 16px 원을 두며 `--text`·`--bg`로 사진 위 경계를 표시한다.
기본·선택·비활성·키보드 초점 상태는 기존 칩/초점 토큰을 따른다. 목록 간격은 기존 4px 단위다.
필터 선택은 설치되지 않은 항목을 비활성으로 표시하며 사용자 파일 불러오기를 제공한다.
화면 검증에는 세 폭, 밝은/어두운 테마, 접힌/펼친 구획과 키보드 핸들 조작을 포함한다.

### 기존 최종 화면 검수 근거

StyleGallery의 같은 패널·스크롤·미디어 계약을 8개 화면과 펼친 상태에 적용했다.
에이전트의 비모달 도구 패널에는 독립 영역을 주고, 폰 모델/정보/속성 시트에는
초점 가둠과 복귀를 연결했다. 노드 그리드는 계획대로 움직이지 않으며 패널이
열릴 때 빈 화면 버튼과 확대 조작만 피해서 배치한다. 노드 대화상자는 body에
렌더링해 캔버스의 잘림 영역에서 분리했다. 템플릿 미니 그래프 글자는 줄바꿈하지 않는다.

`sg-material.mjs context --query 'panel-layout scroll-body-shell sidebar overlay'`
출력은 `~/results/imggen2-codex-h-20261015/stylegallery-context.json`에 보존했다.
자동 계측 외에 원본과 접촉 인화식 모음 캡처를 직접 대조했고, 자동 검사가 놓친
모달 경계 잘림을 검사기에 추가했다. 폰 44px 예외는 제3자 고지 펼침·슬라이더·
인라인 링크로 한정하고 `~/results/imggen2-fe-tools/touch-44-allowlist.json`에 사유를 남겼다.

### 인물보정 그룹 배치 (2026-10-17)

기준 자료의 Portrait Retouching 패널을 따른다. 보정 탭은 사진 편집
묶음(색조정·색감 심화·필터·부분 조정·레벨·커브)과 인물보정 하나로 줄고, 인물보정 본문은
잡티 → 피부 → 얼굴 → 표정 → 치아 → 눈 → 체형 → 유동화 접힘 그룹 순서다. 얼굴 그룹 안에서
하위 선택 칩(얼굴형/비율/눈썹/눈/코/입/대칭/목/볼륨)이 하나의 부위만 보여 준다. 하위 선택
칩과 접힘 그룹은 기존 canvas-retouch__chip·canvas-retouch__group 토큰을 재사용하고 새 색·
반경 토큰은 넣지 않는다. 기준 자료의 성별·연령 칩, 마스터 슬라이더와 메이크업·머리·손·발 그룹은
지원 컨트롤이 없어 만들지 않는다. 기준 자료의 L/R은 사진 기준이므로 좌우 분리 행도 사진 왼쪽을
먼저 보여 주고, 엔진의 인물 해부학 기준 side 규약은 UI 매핑에서만 뒤집는다. 그룹 리셋·좌우
연결·얼굴 선택·적용 동작은 기존 탭과 동일하게 유지한다.

### 기준 자료 참조 사이드 레일 정정 (2026-10-18)

사용자가 제공한 user-reference-20261018의 세 캡처가 최신 구조 정본이다.
전체 색감·마스킹·인물 보정은 오른쪽 세로 레일에서 선택하고 각 패널 안에서
그룹을 펼친다. 기존 가로7탭 배치를 최신 UX 기준으로 유지하지 않는다.
셸은 내부 본문과 외부 레일의 두 영역이며 본문만 세로 스크롤한다.
레일은52px, 아이콘 버튼은44px, 전체 패널은380px, 사진 편집 열은392px이다.
800px 이하에서는48px 레일과 이미지 아래 시트로 전환하며 접은 시트는 레일과
본문을 숨기고 헤더·적용을 남긴다. 기존 색·글자·반경·간격 토큰을 재사용한다.
선택은 surface-3 배경과 text 아이콘, 초점은 focus-ring으로 표현한다.
키보드 위·아래·Home·End로 패널을 바꾸고 초점을 함께 옮긴다.
세 패널은 마운트를 유지해 그룹 접힘과 마스터의 기준값을 보존한다.
인물11그룹의 미구현 항목은 실제 관찰한 세부 목록과 준비 중 상태를 표시하며,
사용할 수 없는 슬라이더를 새로 만들거나 기능 완료로 표시하지 않는다.
성별·연령 분류 및 개별 대상 처리의 동작 연결은 계속 미완료 항목이다.
마스터는 실제 기준 자료 드래그에서 관찰한0~100 기준이며0에서도 기준값을 보존한다.
수치 변경 뒤 원본 복원과 다른 패널 편집 보존은 실제 사용자 경로로 검수한다.

### 인물보정 Beta (2026-10-26)

사용자 요청으로 인물보정 개발은 보류하되 기존 기능은 잠그지 않고 Beta로 표시한다.
사진 편집과 캔버스의 인물 패널 제목에 Beta를 붙이고 기존 컨트롤·검출·저장·프리셋은
그대로 유지한다. 추가 모달·동의·잠금은 두지 않는다. 학습 중단 기록과 기존 자산은
보존하며 나머지 제품 기능을 우선한다.

### 1차 제품 결합 작업 레이아웃 (2026-10-27)

Styles 결과의 주 동작은 현재 후보를 확인하고 다음 작업으로 이어가는 것이다. 우선 정보는 현재 이미지, 같은 입력의 후보, 후속 동작 순서다. 생성 전 종횡비 한 개를 고르고 생성 직후 현재 결과를 기기에 저장할 수 있다. 생성 옵션 패널·자동 다중 생성·별도 보관함 화면은 추가하지 않는다. 후보 목록과 비교는 기존 생성 기록을 사용한다.

Layout: Styles 결과 영역 - 현재 결과와 후보 탐색·후속 동작을 한 작업 흐름으로 연결 -> list-detail + reel (기존 Styles 2단 패널); scroll owner: `.styles-studio__controls`; anti-patterns: 후보를 바꿀 때 현재 결과를 잃는 것, 중첩 세로 스크롤, 후속 동작을 라이브러리에서만 찾는 것.

Node 출력 검토의 주 동작은 출력을 고르고 상태·설정을 확인한 뒤 필요한 결과만 저장하거나 실패한 칸만 다시 실행하는 것이다. 우선 정보는 출력 상태, 실제 입력·설정, 비용/정산과 결과 동작 순서다. 별도 실행 원장이나 unknown 자동 재시도는 추가하지 않는다.

Layout: Node 출력 검토 - 여러 출력과 한 출력의 상세 상태를 함께 검토 -> list-detail (출력 목록 + 상세); scroll owner: `.node-output-review__body`; anti-patterns: 저장 노드 연결에 결과 정보가 종속되는 것, 실행 대상을 선택 상태로 추측하는 것, 캔버스 패널과 문서 스크롤이 경쟁하는 것.

### 노드 선택 툴박스 배치 (P6)

노드 하나를 고르면 xyflow `NodeToolbar`가 그 노드를 따라간다. 배치 규칙은 한 줄이다: 위 줄, 아래 줄, 도킹 순서로 시도한다. 위 줄과 아래 줄은
노드에 붙은 자리만 후보로 치고, 하단 실행 막대를 포함해 캔버스 위에 떠 있는 모든 것(보이는 `.react-flow__panel`, 추가 단추, 힌트, 탭 열,
템플릿 패널)과 8px 이상 떨어져야 한다. 둘 다 안 되면 폰과 같이 실행 막대 바로 밑 왼쪽에 도킹한다. 실행 막대는 움직이지 않는다(크레딧 판매
흐름에서 가장 눈에 띄어야 하는 것이라서). 배치 결과는 `data-placement`로 드러나고, 순수 함수와 표 시험이 규칙을 지킨다. 설계는
`~/results/imggen2-astryx/p6/design/toolbox-final.md`다.

구현은 `placeSelectionToolbox`(`ui/src/lib/toolbarClamp.ts`)와 `NodeSelectionToolbox.tsx`의 `placeToolbox`다. 간격은 `gap = 8`이고 장애물 선택자는
`TOOLBOX_OBSTACLE_SELECTORS`(폰은 템플릿 패널을 뺀 `TOOLBOX_OBSTACLE_SELECTORS_PHONE`)다. 결과 이름은 `above`, `below`, `dock` 셋이며
`data-placement`에 적힌다. 넓은 화면(800px 초과)만 노드를 따라가고 그 밑은 도킹만 한다. 도킹 시작점은 열 오른쪽 + 12px(폰은 12px)와 실행 막대 아래끝 + 8px이다.
검토 막대가 노드 아래에 열려 있으면 아래 줄이 막혀 모든 폭에서 `dock`이 되고, 이때 툴박스가 노드에서 멀어지는 것은 후속으로 남은 설계 결과다.

### 창 윗줄과 접힌 레일 (macOS 창)

접힌 레일은 브라우저와 macOS 창 모두 48px이다(`--nav-rail-w`, `ui-shell.css`). macOS 창의 신호등과 윗줄의 사이드바 토글은 레일보다 넓어서
(`--chrome-strip-w` = `--tl-inset` + 40px, 업데이트 단추가 있으면 `--tl-inset` + 70px) 레일 밖, 화면 왼쪽 위 모서리에 뜬다. 그래서 화면마다 숫자를 따로 두지 않고
`.app`의 토큰 셋을 읽는다. `--chrome-strip-clear`는 윗줄이 레일을 넘어 나온 폭(브라우저와 레일이 열렸을 때는 0, Windows·Linux는 업데이트 단추가 있을 때만 22px), `--chrome-head-inset`은 맨 윗줄에
머리(제목, 단추)를 두는 화면이 왼쪽 안쪽 여백으로 최소한 잡는 값(`padding-left: max(제 값, var(--chrome-head-inset))`), `--chrome-head-drop`은 윗줄 밑에서 시작하는
페이지가 위 여백으로 최소한 잡는 값(`padding-top: max(제 값, var(--chrome-head-drop))`)이다. 이 값은 신호등이 있을 때만 0이 아니다(Windows·Linux의 업데이트 단추 22px는 페이지의 옆 여백이 이미 비킨다). 레일 오른쪽에 탭 열이 붙는 워크플로의 사이드바 패널도 윗줄 밑에서 시작하는 패널이라 이 값을 위 여백으로 읽고, 만들기의 캔버스 도구 머리는 `--chrome-head-inset`을 읽는다. 레일이 열리면 윗줄이 레일 안에 들어가 둘 다 제 값으로 돌아간다.
창 끌기 영역은 윗줄(`.sidebar-top`)과 레일 위 40px이 이어서 맡고, 누르는 요소가 그 안에 들어가면 안 눌린다. 판정은 `ui/e2e/ui-mac-window-rail.spec.ts`가
브라우저에서 macOS 창 모드를 켜고(`window.imggen2Desktop.platform = "darwin"`, `scripts/ui/capture-baseline.mjs --macos`도 같은 방법) 계산된 사각형으로 한다.
