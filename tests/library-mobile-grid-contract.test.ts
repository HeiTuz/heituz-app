import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { postcss, type PostcssNode } from "./_uiRadiusScale.ts";
import { PHONE_COLUMNS, PHONE_GAP, PHONE_HEADER, TABLET_COLUMNS, TABLET_MIN_WIDTH, TABLET_QUERY, phoneRowSize, phoneTileSide, wallColumns } from "../ui/src/lib/libraryGridMetrics.ts";

/**
 * The library's phone layout (800px and narrower) is a wall of squares, three to a row, with only a passive favorite mark. The
 * numbers live in lib/libraryGridMetrics.ts because the virtual lists need them to place rows; the stylesheet has to say the same.
 * Desktop keeps the grid it had.
 */

const CSS_FILE = "ui/src/styles/library-mobile-grid.css";
const PHONE_AT_RULE = "(max-width: 800px)";

interface Rule { readonly selectors: readonly string[]; readonly decls: ReadonlyMap<string, string> }
type WalkedRule = PostcssNode & { selectors: string[]; walkDecls(cb: (decl: { prop: string; value: string }) => void): void };

/** Every rule of a stylesheet that sits inside the given media query (or in none when `media` is null). */
function rulesIn(file: string, media: string | null): Rule[] {
  const rules: Rule[] = [];
  const root = postcss.parse(readFileSync(file, "utf8"), { from: file }) as unknown as { walkRules(cb: (rule: WalkedRule) => void): void };
  root.walkRules((rule) => {
    const parent = rule.parent;
    const inMedia = parent?.type === "atrule" && parent.name === "media" ? parent.params : null;
    if (inMedia !== media) return;
    const decls = new Map<string, string>();
    rule.walkDecls((decl) => decls.set(decl.prop, decl.value));
    rules.push({ selectors: rule.selectors, decls });
  });
  return rules;
}

const find = (rules: readonly Rule[], selector: string): Rule => {
  const rule = rules.find((candidate) => candidate.selectors.includes(selector));
  assert.ok(rule, `no rule for ${selector}`);
  return rule;
};

test("the metrics describe three squares a row, 2 to 4px apart, with the row as tall as the square plus one gap", () => {
  assert.equal(PHONE_COLUMNS, 3);
  assert.ok(PHONE_GAP >= 2 && PHONE_GAP <= 4, `gap ${PHONE_GAP}px is outside 2-4px`);
  const side = phoneTileSide(375);
  assert.ok(Math.abs(side * 3 + PHONE_GAP * 2 - 375) < 1e-9, "three tiles and two gaps fill the row edge to edge");
  assert.ok(side >= 44, "a tile is its own touch target");
  assert.equal(phoneRowSize(375), side + PHONE_GAP);
  assert.ok(PHONE_HEADER >= 24);
});

test("on a phone both tabs lay their tiles out in three columns with the gap the metrics promise", () => {
  const phone = rulesIn(CSS_FILE, PHONE_AT_RULE);
  for (const selector of [".library .gallery__grid", ".library .gallery__grid--virtual"]) {
    const rule = find(phone, selector);
    assert.match(rule.decls.get("grid-template-columns") ?? "", new RegExp(`^repeat\\(${PHONE_COLUMNS},`), selector);
    assert.equal(rule.decls.get("gap"), `${PHONE_GAP}px`, selector);
  }
  assert.equal(find(phone, ".library .gallery__virtual-row").decls.get("padding"), "0", "the rows run edge to edge");
  assert.equal(find(phone, ".library .assets-grid-row").decls.get("gap"), `${PHONE_GAP}px`);
  assert.equal(find(phone, ".library .assets-grid-scroll").decls.get("padding"), "0");
  assert.equal(find(phone, ".library .gallery__group-header--virtual").decls.get("height"), `${PHONE_HEADER}px`, "the header is as tall as the virtual list assumes");
});

test("on a phone nothing sits over a tile: no action row, star, delete button, chip, parent link or label", () => {
  const hidden = new Set(rulesIn(CSS_FILE, PHONE_AT_RULE).filter((rule) => rule.decls.get("display") === "none").flatMap((rule) => rule.selectors));
  for (const selector of [
    ".library .gallery__chain-overlay", ".library .gallery__tile-wrap .favorite-star", ".library .gallery__delete",
    ".library .gallery__tile-wrap .provenance-chip", ".library .gallery__parent-slot",
    ".library .assets-grid-scroll .assets-tile .favorite-star", ".library .assets-grid-scroll .assets-tile .asset-element-toggle", ".library .assets-grid-scroll .assets-tile__delete",
    ".library .assets-grid-scroll .assets-tile__meta",
  ]) assert.ok(hidden.has(selector), `${selector} is not hidden on a phone`);
});

test("a tablet (600px up to 800px) lays the same tiles out in four columns, and the JS metrics agree", () => {
  assert.equal(TABLET_COLUMNS, 4);
  assert.equal(TABLET_QUERY, `(min-width: ${TABLET_MIN_WIDTH}px)`);
  assert.deepEqual([wallColumns(false), wallColumns(true)], [PHONE_COLUMNS, TABLET_COLUMNS]);
  const side = phoneTileSide(768, TABLET_COLUMNS);
  assert.ok(Math.abs(side * TABLET_COLUMNS + PHONE_GAP * (TABLET_COLUMNS - 1) - 768) < 1e-9, "four tiles and three gaps fill the row edge to edge");
  assert.equal(phoneRowSize(768, TABLET_COLUMNS), side + PHONE_GAP);
  const tablet = rulesIn(CSS_FILE, `(min-width: ${TABLET_MIN_WIDTH}px) and (max-width: 800px)`);
  for (const selector of [".library .gallery__grid", ".library .gallery__grid--virtual"]) {
    assert.match(find(tablet, selector).decls.get("grid-template-columns") ?? "", new RegExp(`^repeat\\(${TABLET_COLUMNS},`), selector);
  }
});

test("a picked tile shows a ring and a check mark, and the focus ring is drawn inside the tile", () => {
  const phone = rulesIn(CSS_FILE, PHONE_AT_RULE);
  const ring = find(phone, ".library .gallery__tile--picked::after");
  assert.match(ring.decls.get("border") ?? "", /var\(--accent\)/);
  const check = find(phone, ".library .library-tile-check");
  assert.match(check.decls.get("background") ?? "", /var\(--accent\)/);
  assert.equal(check.decls.get("pointer-events"), "none", "the check is not a button");
  assert.match(find(phone, ".library .assets-tile.is-picked .assets-tile__media::after").decls.get("border") ?? "", /var\(--accent\)/);
  for (const selector of [".library .gallery__tile:focus-visible", ".library .assets-grid-scroll .assets-tile:focus-visible .assets-tile__media"]) {
    assert.match(find(phone, selector).decls.get("outline") ?? "", /^\d+px solid/, selector);
  }
});

test("desktop keeps the grids it had: the stylesheet only changes anything under the phone query", () => {
  const outside = rulesIn(CSS_FILE, null);
  assert.deepEqual(outside.map((rule) => [rule.selectors, [...rule.decls]]), [
    [[".library-tile-check"], [["display", "none"]]],
    [[".library-tile-favorite"], [["display", "none"]]],
  ], "outside the query only passive phone markers stay off the desktop grid");
  const desktop = find(rulesIn("ui/src/styles/gallery-modal.css", null), ".gallery__grid");
  assert.match(desktop.decls.get("grid-template-columns") ?? "", /auto-fill, minmax\(170px, 1fr\)/);
  assert.equal(desktop.decls.get("gap"), "10px");
  assert.match(readFileSync("ui/src/main.tsx", "utf8"), /import "\.\/styles\/library-mobile-grid\.css";/);
});
