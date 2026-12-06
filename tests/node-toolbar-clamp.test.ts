import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  avoidObstacles, boxesOverlap, CANVAS_OVERLAY_SELECTORS, clampMenuRect, clampShift, headingStrip, menuBounds, placeSelectionToolbox,
  TOOLBOX_OBSTACLE_SELECTORS, TOOLBOX_OBSTACLE_SELECTORS_PHONE, type MenuBounds,
} from "../ui/src/lib/toolbarClamp.ts";

describe("clampShift", () => {
  const cases = [
    { name: "keeps a toolbar inside the bounds", left: 400, right: 900, min: 352, max: 1272, shift: 0 },
    { name: "clears an open sidebar", left: -100, right: 400, min: 352, max: 1272, shift: 452 },
    { name: "clears a closed sidebar", left: 20, right: 520, min: 52, max: 952, shift: 32 },
    { name: "clears the right canvas edge", left: 700, right: 1200, min: 352, max: 952, shift: -248 },
    { name: "keeps exact boundary alignment", left: 352, right: 952, min: 352, max: 952, shift: 0 },
    { name: "left-aligns an oversized toolbar extending right", left: 400, right: 1100, min: 352, max: 952, shift: -48 },
    { name: "left-aligns an oversized toolbar crossing both edges", left: 100, right: 1100, min: 352, max: 952, shift: 252 },
    { name: "preserves fractional viewport coordinates", left: 351.25, right: 851.75, min: 352, max: 952, shift: 0.75 },
    { name: "left-aligns when no usable width remains", left: 100, right: 600, min: 352, max: 300, shift: 252 },
  ];
  for (const row of cases) {
    it(row.name, () => {
      const shift = clampShift(row.left, row.right, row.min, row.max);
      assert.equal(shift, row.shift);
    });
  }
});

describe("the selection toolbox is placed by its own measure, in both directions", () => {
  const source = () => readFileSync("ui/src/components/node-canvas/NodeSelectionToolbox.tsx", "utf8");
  const css = (file: string) => readFileSync(`ui/src/styles/${file}`, "utf8");

  it("the source asks placeSelectionToolbox for the place and writes it as a shift and a lift, with the place named on the element", () => {
    const text = source();
    assert.match(text, /placeSelectionToolbox\(/);
    assert.match(text, /--node-toolbar-shift/);
    assert.match(text, /--node-toolbar-lift/);
    assert.match(text, /dataset\.placement/);
    assert.doesNotMatch(text, /toolbarBounds\(/, "the old horizontal-only bounds are gone");
    assert.match(text, /isVisible=\{!menu\.anchor\}/, "the toolbar still hides while the context menu is open");
  });

  it("the stylesheet moves the toolbox on both axes and the template panel of a phone starts under the measured bottom", () => {
    const shell = css("node-studio-shell.css");
    assert.match(shell, /--node-toolbar-lift: 0px/);
    assert.match(shell, /translate: var\(--node-toolbar-shift\) var\(--node-toolbar-lift\)/);
    const template = css("template-setup.css");
    assert.match(template, /top: calc\(var\(--node-toolbox-bottom, 250px\) \+ var\(--sp-2\)\)/);
    assert.doesNotMatch(template, /top: 236px/);
    assert.match(source(), /--node-toolbox-bottom/);
  });

  it("the obstacles it measures are watched, so a bar that grows moves the toolbox", () => {
    const text = source();
    assert.match(text, /new ResizeObserver\(run\)/);
    assert.match(text, /observer\.observe\(element\)/);
  });
});

describe("clampMenuRect and menuBounds", () => {
  const viewport = { width: 1280, height: 800 };
  const canvas = { left: 352, top: 48, right: 1272, bottom: 780 };

  it("keeps a menu that is already inside unchanged", () => {
    const bounds = menuBounds(canvas, null, viewport);
    assert.deepEqual(clampMenuRect({ left: 400, top: 200, width: 208, height: 148 }, bounds), { left: 400, top: 200 });
  });

  it("pulls a menu that overflows right and bottom back inside", () => {
    const bounds = menuBounds(canvas, null, viewport);
    assert.deepEqual(clampMenuRect({ left: 1200, top: 700, width: 208, height: 148 }, bounds), { left: 1056, top: 624 });
  });

  it("moves a menu out from under the sidebar", () => {
    const bounds = menuBounds(canvas, 344, viewport);
    assert.equal(bounds.left, 360, "the canvas edge and the sidebar plus the margin");
    assert.deepEqual(clampMenuRect({ left: 60, top: 200, width: 208, height: 148 }, bounds), { left: 360, top: 200 });
  });

  it("ignores a sidebar that lies over the whole canvas (a phone), so the bounds never turn inside out", () => {
    const phone = { width: 375, height: 812 };
    const bounds = menuBounds({ left: 0, top: 0, right: 375, bottom: 812 }, 375, phone);
    assert.deepEqual(bounds, { left: 8, top: 8, right: 367, bottom: 804 });
    assert.deepEqual(clampMenuRect({ left: 300, top: 700, width: 208, height: 148 }, bounds), { left: 159, top: 656 });
  });

  it("aligns a menu larger than the bounds to their left and top edges", () => {
    const bounds = menuBounds(canvas, null, viewport);
    const large = { left: 900, top: 400, width: 1200, height: 900 };
    assert.deepEqual(clampMenuRect(large, bounds), { left: bounds.left, top: bounds.top });
  });

  it("falls back to the window less the margin when there is no canvas rect", () => {
    assert.deepEqual(menuBounds(null, 344, viewport), { left: 8, top: 8, right: 1272, bottom: 792 });
    assert.deepEqual(clampMenuRect({ left: -20, top: -20, width: 208, height: 148 }, menuBounds(null, null, viewport)), { left: 8, top: 8 });
  });

  it("a phone window is the limit when the canvas is taller or wider than the window", () => {
    const bounds = menuBounds({ left: 0, top: 0, right: 3000, bottom: 2000 }, null, { width: 800, height: 600 });
    assert.deepEqual(bounds, { left: 8, top: 8, right: 792, bottom: 592 });
    assert.deepEqual(clampMenuRect({ left: 700, top: 500, width: 208, height: 148 }, bounds), { left: 584, top: 444 });
  });
});

describe("avoidObstacles: what floats over the canvas is not a place for a menu", () => {
  const bounds = { left: 8, top: 100, right: 1000, bottom: 700 };
  const size = { width: 360, height: 200 };
  // The right panel (a drawer over the canvas) and a small bar at the bottom.
  const panel = { left: 760, top: 0, right: 1000, bottom: 768 };
  const bar = { left: 400, top: 640, right: 740, bottom: 690 };

  it("keeps a menu that touches nothing where the clamp puts it", () => {
    assert.deepEqual(avoidObstacles({ left: 100, top: 200, ...size }, bounds, [panel, bar]), { left: 100, top: 200 });
  });

  it("moves a menu that lies on the right panel to the left of it, with a gap", () => {
    const at = avoidObstacles({ left: 900, top: 200, ...size }, bounds, [panel]);
    assert.equal(at.left + size.width, panel.left - 8, "its right edge is a gap away from the panel");
    assert.equal(at.top, 200, "the same height");
  });

  it("moves a menu that lies on a bar above it when there is room above", () => {
    const at = avoidObstacles({ left: 500, top: 560, ...size }, bounds, [bar]);
    assert.equal(at.top + size.height, bar.top - 8);
    assert.equal(at.left, 500);
  });

  it("moves a menu below an obstacle when above is out of the bounds", () => {
    const heading = { left: 12, top: 110, right: 380, bottom: 166 };
    const at = avoidObstacles({ left: 12, top: 110, width: 150, height: 54 }, bounds, [heading]);
    assert.equal(at.top, heading.bottom + 8);
    assert.equal(boxesOverlap({ left: at.left, top: at.top, right: at.left + 150, bottom: at.top + 54 }, heading), false);
  });

  it("is clamped into the bounds before it is moved around the obstacles", () => {
    const at = avoidObstacles({ left: 2000, top: 2000, ...size }, bounds, [panel, bar]);
    assert.ok(at.left >= bounds.left && at.left + size.width <= bounds.right);
    assert.ok(at.top >= bounds.top && at.top + size.height <= bounds.bottom);
    assert.equal(boxesOverlap({ left: at.left, top: at.top, right: at.left + size.width, bottom: at.top + size.height }, panel), false);
  });

  it("keeps the clamped place when no place beside the obstacles is free, so the menu is never lost", () => {
    const everything = { left: 0, top: 0, right: 1000, bottom: 768 };
    assert.deepEqual(avoidObstacles({ left: 100, top: 200, ...size }, bounds, [everything]), clampMenuRect({ left: 100, top: 200, ...size }, bounds));
  });

  it("takes the nearest free place and, between equals, above before below before left before right", () => {
    const block = { left: 300, top: 300, right: 700, bottom: 500 };
    const at = avoidObstacles({ left: 400, top: 350, width: 100, height: 100 }, { left: 0, top: 0, right: 1000, bottom: 1000 }, [block]);
    assert.equal(at.top + 100, block.top - 8, "above is as near as below here and is taken first");
  });

  it("treats a point as a menu of one pixel", () => {
    const at = avoidObstacles({ left: 900, top: 300, width: 1, height: 1 }, bounds, [panel]);
    assert.equal(at.left, panel.left - 8 - 1);
  });
});

describe("headingStrip", () => {
  it("is the top of a box, and the whole box when that is shorter", () => {
    assert.deepEqual(headingStrip({ left: 10, top: 20, right: 300, bottom: 800 }), { left: 10, top: 20, right: 300, bottom: 76 });
    assert.deepEqual(headingStrip({ left: 10, top: 20, right: 300, bottom: 50 }), { left: 10, top: 20, right: 300, bottom: 50 });
  });
});

describe("the floating controls are placed by what is drawn, not by fixed corners", () => {
  it("the palette is measured and kept in the canvas by the same clamp as the context menu", () => {
    const palette = readFileSync("ui/src/components/node-canvas/NodeCommandPalette.tsx", "utf8");
    assert.match(palette, /clampMenuElement\(sectionRef\.current, menuCanvasOf\(\), document\.querySelector\("\.node-studio-sidebar"\), CANVAS_OVERLAY_SELECTORS\)/);
    assert.doesNotMatch(palette, /window\.innerWidth/, "no longer clamped to the window");
  });

  it("the point a dropped connection opens the list at is moved to the visible canvas before the node is placed", () => {
    const source = readFileSync("ui/src/components/node-canvas/useNodeConnectionController.ts", "utf8");
    assert.match(source, /visiblePointOfCanvas\(/);
    assert.match(source, /setPalette\(\{ anchor: \{ clientX: seen\.x, clientY: seen\.y \}, sourcePort \}\)/);
  });

  it("the selection bar of a phone takes its place from custom properties the clamp sets, with the corner as the fallback", () => {
    const css = readFileSync("ui/src/styles/node-studio-shell.css", "utf8");
    assert.match(css, /top: var\(--node-toolbox-top, 112px\) !important; left: var\(--node-toolbox-left, 12px\) !important/);
    assert.match(css, /top: var\(--node-toolbox-top, 196px\) !important/);
    assert.match(css, /top: var\(--node-toolbox-top, 220px\) !important/);
    const source = readFileSync("ui/src/components/node-canvas/NodeSelectionToolbox.tsx", "utf8");
    assert.match(source, /placeSelectionToolbox\(/);
    assert.match(source, /react-flow__node\.selected/, "the headings of the selected nodes are what it keeps clear of");
    assert.match(source, /\.node-run-bar/, "the dock starts under the run bar, measured where it is drawn");
  });
});

describe("placeSelectionToolbox", () => {
  const box = (left: number, top: number, right: number, bottom: number): MenuBounds => ({ left, top, right, bottom });
  const raw = (left: number, top: number, width = 150, height = 42) => ({ left, top, width, height });
  const wide = box(68, 8, 1166, 992);
  const bar = box(598, 12, 1162, 75);
  const dock = { left: 72, top: 83 };
  const place = (over: Partial<Parameters<typeof placeSelectionToolbox>[0]> & Pick<Parameters<typeof placeSelectionToolbox>[0], "raw" | "selection">) =>
    placeSelectionToolbox({ bounds: wide, obstacles: [bar], headings: [], dock, follow: true, ...over });

  it("U1 goes above, to the left of the bar, 8px clear of it", () => {
    assert.deepEqual(place({ selection: box(384, 92, 704, 492), raw: raw(469, 42) }), { placement: "above", left: 440, top: 42 });
  });
  it("U2 a node under the bar's span has no attached place above, so it goes below", () => {
    assert.deepEqual(place({ selection: box(700, 92, 1020, 492), raw: raw(785, 42) }), { placement: "below", left: 785, top: 500 });
  });
  it("U3 a heading panned under the bar leaves no row above inside the bounds", () => {
    assert.deepEqual(place({ selection: box(384, 40, 704, 440), raw: raw(469, -10) }), { placement: "below", left: 469, top: 448 });
  });
  it("U4 docks when the row above and the row below are both blocked", () => {
    assert.deepEqual(place({ selection: box(700, -300, 1020, 60), raw: raw(785, -350) }), { placement: "dock", left: 72, top: 83 });
  });
  it("U5 docks when the selection is entirely off screen", () => {
    assert.deepEqual(place({ selection: box(300, -900, 620, -500), raw: raw(385, -950) }), { placement: "dock", left: 72, top: 83 });
  });
  it("U6 a session title 1px inside the margin pushes it left, not to an unattached place on the right", () => {
    const title = box(700, 15, 860, 35);
    assert.deepEqual(place({ selection: box(560, 92, 880, 492), raw: raw(645, 42), obstacles: [title] }), { placement: "above", left: 542, top: 42 });
  });
  it("U7 a drawer over the canvas on a 960 window is passed on its left", () => {
    const result = place({ bounds: box(68, 8, 952, 592), selection: box(600, 200, 920, 600), raw: raw(685, 150), obstacles: [box(720, 0, 960, 600)] });
    assert.deepEqual(result, { placement: "above", left: 562, top: 150 });
  });
  it("U8 a tall multi-selection with a batch bar below docks, clear of the headings", () => {
    const result = place({
      selection: box(200, 20, 1100, 840), raw: raw(575, -30), obstacles: [bar, box(176, 860, 1210, 948)],
      headings: [box(200, 20, 520, 76), box(780, 20, 1100, 76)],
    });
    assert.deepEqual(result, { placement: "dock", left: 72, top: 83 });
  });
  it("U9 keeps the horizontal clamp: left edge, right edge and clear of an open sidebar", () => {
    const viewport = { width: 1280, height: 800 };
    const canvas = box(352, 48, 1272, 780);
    const row = (sidebar: number | null, left: number, selection: MenuBounds) => place({ bounds: menuBounds(canvas, sidebar, viewport), obstacles: [], selection, raw: raw(left, 300, 500) });
    assert.equal(row(null, 100, box(100, 350, 600, 700)).left, 360);
    assert.equal(row(null, 1100, box(1100, 350, 1500, 700)).left + 500, 1264);
    assert.equal(row(400, 60, box(60, 350, 500, 700)).left, 408);
    assert.equal(row(null, 100, box(100, 350, 600, 700)).top, 300, "far from the bar the row above is kept");
  });
  it("U10 on a phone it docks, below the heading that sits on the start", () => {
    const result = placeSelectionToolbox({
      follow: false, raw: raw(0, 0, 150, 54), selection: box(12, 196, 380, 600), bounds: box(8, 8, 382, 836),
      obstacles: [], headings: [box(12, 196, 380, 252)], dock: { left: 12, top: 196 },
    });
    assert.deepEqual(result, { placement: "dock", left: 12, top: 260 });
  });
  it("U11 on a phone with large text the dock starts under the longer bar", () => {
    const barBottom = 240;
    const result = placeSelectionToolbox({
      follow: false, raw: raw(0, 0, 150, 54), selection: box(12, 300, 380, 600), bounds: box(8, 8, 382, 836),
      obstacles: [], headings: [], dock: { left: 12, top: Math.max(196, barBottom + 8) },
    });
    assert.deepEqual(result, { placement: "dock", left: 12, top: 248 });
  });
  it("U12 a raw place that only comes within 8px of the bar is still moved", () => {
    assert.deepEqual(place({ selection: box(384, 92, 704, 492), raw: raw(445, 42) }), { placement: "above", left: 440, top: 42 });
  });
  it("U13 the obstacle selectors", () => {
    const wideList: readonly string[] = TOOLBOX_OBSTACLE_SELECTORS;
    const phoneList: readonly string[] = TOOLBOX_OBSTACLE_SELECTORS_PHONE;
    for (const selector of [".react-flow__panel", ".node-studio-status", ".node-canvas__add-root", ".node-canvas__hint", ...CANVAS_OVERLAY_SELECTORS]) {
      assert.ok(wideList.includes(selector), selector);
    }
    assert.ok(phoneList.includes(".react-flow__panel:not(.template-setup-panel)"));
    assert.ok(!phoneList.includes(".react-flow__panel"));
    assert.equal(phoneList.length, wideList.length);
  });
});
