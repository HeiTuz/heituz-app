import { test } from "node:test";
import assert from "node:assert/strict";
import { rootTokens, toPx, touchLen } from "./_cssLength.ts";

// The app's size tokens are rem, so a larger browser font size grows type, spacing and controls together. The unit is the contract, so this
// test reads the spelling on purpose; the px values are the frozen scale they must resolve to at a 16px root.
const FROZEN_PX: Record<string, number> = {
  "--fs-caption": 11, "--fs-small": 12, "--fs-body": 13, "--fs-body-lg": 14, "--fs-heading-sm": 16, "--fs-heading": 18, "--fs-title": 20, "--fs-title-lg": 26,
  "--sp-1": 4, "--sp-2": 8, "--sp-3": 12, "--sp-4": 16, "--sp-5": 20, "--sp-6": 24, "--sp-8": 32,
  "--control-h-sm": 28, "--control-h": 32, "--control-h-lg": 36, "--control-pad-x": 12,
};

test("the type, spacing and control tokens are rem and resolve to the frozen px scale at a 16px root", () => {
  const tokens = rootTokens();
  for (const [name, px] of Object.entries(FROZEN_PX)) {
    assert.match(tokens[name] ?? "", /^\d*\.?\d+rem$/, `${name} is a plain rem length`);
    assert.equal(toPx(tokens[name]), px, `${name} is ${px}px at a 16px root`);
    assert.equal(Number.parseFloat(tokens[name]) * 16 % 0.5, 0, `${name} is not a rounded rem (rem x 16 is a multiple of 0.5)`);
  }
});

test("radii and line heights stay as they were: a radius is a shape and a line height already follows its font", () => {
  const tokens = rootTokens();
  assert.match(tokens["--r-pill"], /^999px$/);
  assert.match(tokens["--r-3xl"], /^20px$/);
  assert.match(tokens["--lh-tight"], /^1\.3$/);
  assert.match(tokens["--lh-body"], /^1\.45$/);
});

test("--touch-min is a finger's size: 44px at the default root, grows with a larger root and stops at 44px for a smaller one", () => {
  const touch = rootTokens()["--touch-min"];
  assert.equal(touch, "max(44px, 2.75rem)");
  assert.equal(toPx(touch), 44);
  assert.equal(toPx(touch, { root: 12 }), 44, "a small browser font does not shrink the touch target");
  assert.equal(toPx(touch, { root: 20 }), 55);
});

test("touchLen accepts 44px and --touch-min but not a bare rem value or a root-following token", () => {
  const re = new RegExp(`^width:\\s*${touchLen()}$`);
  for (const ok of ["width: 44px", "width: var(--touch-min)"]) assert.match(ok, re);
  for (const bad of ["width: 2.75rem", "width: var(--r-md)", "width: var(--sp-2)"]) assert.doesNotMatch(bad, re);
});
