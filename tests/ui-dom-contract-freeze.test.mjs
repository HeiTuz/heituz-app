import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildContract, classEmitted, classProvided, compareContract, extractFromText, formatFixture, testidEmitted, testidProvided } from "../scripts/ui/lib/domContract.mjs";

// The classes and data-testid values that ui/e2e and tests/ select on are a contract with the screens (plan v2 5.1-1, 6.3). The fixture
// tests/fixtures/contracts/dom-contract.json records them and whether the app source supplied each one when it was taken; this test
// fails when a name the source used to supply, and a test still selects on, is gone. Regenerating the fixture (node scripts/ui/dom-contract.mjs
// --write) is the integrator's job; a bundle fixes the selector line in the test or restores the class.
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const fixturePath = join(root, "tests/fixtures/contracts/dom-contract.json");
const fixtureText = readFileSync(fixturePath, "utf8");
const fixture = JSON.parse(fixtureText);

test("the extraction rules: first selector argument, class-list assertions, getByTestId, ${} skipped", () => {
  const found = extractFromText([
    'await page.locator(".nav-rail button.active").click();',
    "await expect(page.locator('[data-testid=\"layers-node-run\"]')).toBeVisible();",
    'await expect(card).toHaveClass("a b--on");',
    'page.getByTestId("fal-quote").click();',
    "page.locator(`.dyn-${name}`);",
    'const note = ".not-a-selector";',
    'el.classList.contains("only-this");',
  ].join("\n"));
  assert.deepEqual([...found.classes].sort(), ["a", "active", "b--on", "nav-rail", "only-this"]);
  assert.deepEqual([...found.testids].sort(), ["fal-quote", "layers-node-run"]);
});

test("provided: a class token in the sources counts, a react-flow class is vendor, a testid must appear as a whole value", () => {
  const sources = { tokens: new Set(["nav-rail", "nav-rail__item"]), text: 'data-testid="fal-quote" x data-testid="fal-quote-extra"' };
  assert.ok(classProvided(sources, "nav-rail__item"));
  assert.ok(!classProvided(sources, "nav-rail__gone"));
  assert.ok(classProvided(sources, "react-flow__node"));
  assert.ok(testidProvided(sources, "fal-quote"));
  assert.ok(!testidProvided(sources, "fal"), "a prefix of another id is not the id");
});

test("compareContract separates regressions from new, unprovided and dropped names", () => {
  const baseline = { classes: [{ name: "kept", provided: true }, { name: "gone", provided: true }, { name: "never", provided: false }, { name: "unused", provided: true }], testids: [{ name: "t1", provided: true }] };
  const current = { classes: [{ name: "kept", provided: true }, { name: "gone", provided: false }, { name: "never", provided: false }, { name: "fresh", provided: false }], testids: [{ name: "t1", provided: false }] };
  const result = compareContract(baseline, current);
  assert.deepEqual(result.regressions, [{ kind: "classes", name: "gone" }, { kind: "testids", name: "t1" }]);
  assert.deepEqual(result.unprovided, [{ kind: "classes", name: "fresh" }]);
  assert.deepEqual(result.dropped, [{ kind: "classes", name: "unused" }]);
  assert.deepEqual(result.added, [{ kind: "classes", name: "fresh" }]);
});

test("emitted: a class left only in a CSS rule or a comment is provided but not emitted, and losing the emitter is a regression", () => {
  const sources = {
    tokens: new Set(["home-card", "old-card", "nav-rail"]), emittedTokens: new Set(["home-card"]),
    text: 'data-testid="plan-ok" /* data-testid="plan-gone" */', emittedText: 'data-testid="plan-ok"',
  };
  assert.ok(classProvided(sources, "old-card") && !classEmitted(sources, "old-card"), "a dead CSS rule does not put a class on an element");
  assert.ok(classEmitted(sources, "home-card"));
  assert.ok(classEmitted(sources, "react-flow__node"), "vendor classes are never the app's to emit");
  assert.ok(testidProvided(sources, "plan-gone") && !testidEmitted(sources, "plan-gone"));
  const baseline = { classes: [{ name: "home-card", provided: true, emitted: true }, { name: "dynamic", provided: true, emitted: false }], testids: [] };
  const lostEmitter = { classes: [{ name: "home-card", provided: true, emitted: false }, { name: "dynamic", provided: true, emitted: false }], testids: [] };
  assert.deepEqual(compareContract(baseline, lostEmitter).regressions, [{ kind: "classes", name: "home-card" }]);
  const legacy = { classes: [{ name: "home-card", provided: true }], testids: [] };
  assert.deepEqual(compareContract(legacy, lostEmitter).regressions, [], "an old fixture entry with no emitted flag is judged by provided alone");
});

test("the fixture is in the canonical one-entry-per-line form and lists names in order", () => {
  assert.equal(fixtureText, formatFixture(fixture));
  for (const kind of ["classes", "testids"]) {
    const names = fixture[kind].map((entry) => entry.name);
    assert.deepEqual(names, [...names].sort(), `${kind} are sorted`);
    assert.equal(new Set(names).size, names.length);
  }
  assert.ok(fixture.classes.length > 300 && fixture.testids.length > 60, "the fixture was taken from the real tree");
});

test("no class or testid that the app source supplied at the baseline has disappeared while tests still select on it", () => {
  const result = compareContract(fixture, buildContract(root));
  assert.deepEqual(result.regressions, []);
});
