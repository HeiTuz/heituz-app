import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportThreadsFeed } from "../lib/presetFeed/exportThreads.js";
import { peopleCountFromCharacter, peopleCountFromIdentitySpec, peopleFromCast, readRunIdentitySpec } from "../lib/presetFeed/peopleFromCast.js";
import { readThreadsRun } from "../lib/presetFeed/threadsRun.js";
import type { PresetFeed } from "../shared/preset/feedTypes.js";
import { writeRun, type RunSpec } from "./_presetFeedFixture.js";

/** Last-resort people: concept.character (one name → 1) or identity_spec.people (length 1 or 2). */

let base: string;
let seq = 0;
before(async () => { base = await mkdtemp(join(tmpdir(), "imggen2-people-cast-")); });
after(async () => { await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });

const one = { people: [{ who: "woman" }] };
const two = { people: [{ who: "woman", ref: { kind: "photo", number: 1 } }, { who: "man", ref: { kind: "photo", number: 2 }, character: "Doyun" }] };

async function source(specs: readonly RunSpec[]): Promise<string> {
  const root = join(base, `threads-${++seq}`);
  await mkdir(join(root, "runs"), { recursive: true });
  for (const spec of specs) await writeRun(root, spec);
  return root;
}

async function candidate(root: string, id: string) {
  const read = await readThreadsRun(join(root, "runs"), id, undefined);
  assert.equal(read.ok, true, JSON.stringify(read));
  return (read as { ok: true; candidate: { people?: unknown; framing?: unknown } }).candidate;
}

test("a single character name is one person, and identity_spec.people of length 1 or 2 is that count", () => {
  assert.equal(peopleCountFromCharacter({ character: "Chaewon" }), 1);
  assert.equal(peopleCountFromCharacter({ character: "  Xiǎo Lán  " }), 1);
  assert.equal(peopleCountFromIdentitySpec(one), 1);
  assert.equal(peopleCountFromIdentitySpec(two), 2);
  assert.equal(peopleFromCast({ character: "Hyeju" }, one), 1, "both say 1");
  assert.equal(peopleFromCast({}, two), 2, "spec only");
  assert.equal(peopleFromCast({ character: "Juri" }, undefined), 1, "character only");
});

test("three or more, an unknown shape, or an empty name is left empty, and characters (the pool) is not a count", () => {
  assert.equal(peopleCountFromCharacter({ character: "" }), undefined);
  assert.equal(peopleCountFromCharacter({ character: "   " }), undefined);
  assert.equal(peopleCountFromCharacter({}), undefined);
  assert.equal(peopleCountFromCharacter({ character: ["Juri", "Doyun"] }), undefined, "array character is not a known shape");
  assert.equal(peopleCountFromCharacter({ character: { name: "Juri" } }), undefined);
  assert.equal(peopleCountFromCharacter({ characters: ["Xiǎo Lán", "Juri", "hana", "Aiba"] }), undefined, "the 4-name pool is not people");
  assert.equal(peopleCountFromCharacter({ character: "Juri", characters: ["Xiǎo Lán", "Juri", "hana", "Aiba"] }), 1, "character still counts as one; the pool is ignored");
  assert.equal(peopleCountFromIdentitySpec({ people: [{ who: "woman" }, { who: "man" }, { who: "woman" }] }), undefined);
  assert.equal(peopleCountFromIdentitySpec({ people: [] }), undefined);
  assert.equal(peopleCountFromIdentitySpec({ people: 1 }), undefined);
  assert.equal(peopleCountFromIdentitySpec({ people: ["woman"] }), undefined, "entries must be objects");
  assert.equal(peopleCountFromIdentitySpec({}), undefined);
  assert.equal(peopleCountFromIdentitySpec(null), undefined);
});

test("when character says 1 and identity_spec says 2, the count is left empty", () => {
  assert.equal(peopleFromCast({ character: "Juri" }, two), undefined);
});

test("a spec that is there but not 1 or 2 people does not fall through to character; only a missing spec does", () => {
  const juri = { character: "Juri" };
  assert.equal(peopleFromCast(juri, { people: [{}, {}, {}] }), undefined, "three people");
  assert.equal(peopleFromCast(juri, { people: [] }), undefined, "no people");
  assert.equal(peopleFromCast(juri, { people: ["a", "b"] }), undefined, "string array");
  assert.equal(peopleFromCast(juri, { people: 1 }), undefined, "people is not an array");
  assert.equal(peopleFromCast(juri, {}), undefined, "a spec without people");
  assert.equal(peopleFromCast(juri, "woman"), undefined, "a spec that is not an object");
  assert.equal(peopleFromCast(juri, undefined), 1, "no spec: character stands alone");
  assert.equal(peopleFromCast(juri, null), 1, "a null spec is no spec");
  assert.equal(peopleFromCast({}, { people: [{}, {}, {}] }), undefined, "no character either");
});

test("a run with one named character, or a two-person identity_spec, gets that people count", async () => {
  const root = await source([
    { id: "2026-12-02-morning", character: "Chaewon" },
    { id: "2026-12-03-morning", identitySpec: one },
    { id: "2026-12-07-lunch", character: "Juri", identitySpec: two },
  ]);
  assert.equal((await candidate(root, "2026-12-02-morning")).people, 1);
  assert.equal((await candidate(root, "2026-12-03-morning")).people, 1);
  assert.equal((await candidate(root, "2026-12-07-lunch")).people, undefined, "character 1 vs spec 2");
  const couple = await source([{ id: "2026-12-08-lunch", identitySpec: two }]);
  assert.equal((await candidate(couple, "2026-12-08-lunch")).people, 2);
});

test("package, concept, state and the id table keep their people; the fallback does not override them", async () => {
  const root = await source([
    { id: "2026-12-04-lunch", character: "Chaewon", conceptPeople: 1 },                 // concept already has 1
    { id: "2026-12-05-lunch", character: "Juri", people: 2 },                          // package wins (2, not 1)
    { id: "2026-12-06-lunch", character: "hana", conceptPeople: null },                // explicit null is empty → fallback 1
    { id: "2026-12-01-morning", character: "someone" },                                 // listed in the id table as 1
    { id: "2026-11-28-lunch", character: "Juri" },                                      // id table two-person run: stays 2
  ]);
  assert.equal((await candidate(root, "2026-12-04-lunch")).people, 1);
  assert.equal((await candidate(root, "2026-12-05-lunch")).people, 2, "package people wins over character");
  assert.equal((await candidate(root, "2026-12-06-lunch")).people, 1, "null falls through to character");
  assert.equal((await candidate(root, "2026-12-01-morning")).people, 1, "id table already has 1");
  assert.equal((await candidate(root, "2026-11-28-lunch")).people, 2, "id table already has 2; character is not applied");
});

test("a three-person or pool-only run stays untagged, and export writes 1 or 2 only when the sources agree", async () => {
  const root = await source([
    { id: "2026-12-02-morning", writtenAt: "2026-12-02T03:00:00+00:00", character: "Chaewon", identitySpec: one },
    { id: "2026-12-03-morning", writtenAt: "2026-12-03T03:00:00+00:00", character: "Hyeju" },
    { id: "2026-12-04-morning", writtenAt: "2026-12-04T03:00:00+00:00", identitySpec: one },
    { id: "2026-12-04-lunch", writtenAt: "2026-12-04T06:00:00+00:00", characters: ["Xiǎo Lán", "Juri", "hana", "Aiba"] },
    { id: "2026-12-05-lunch", writtenAt: "2026-12-05T06:00:00+00:00", identitySpec: { people: [{ who: "woman" }, { who: "man" }, { who: "woman" }] } },
    { id: "2026-12-06-lunch", writtenAt: "2026-12-06T06:00:00+00:00", character: "Juri", identitySpec: two },
    { id: "2026-12-07-lunch", writtenAt: "2026-12-07T06:00:00+00:00", character: "Juri", identitySpec: { people: [{ who: "a" }, { who: "b" }, { who: "c" }] } },
  ]);
  const out = join(base, `feed-${++seq}`);
  const summary = await exportThreadsFeed({ sourceDir: root, outDir: out });
  assert.equal(summary.included.length, 7);
  const feed = JSON.parse(await readFile(join(out, "feed.json"), "utf8")) as PresetFeed;
  const byId = new Map(feed.presets.map((item) => [item.id, item]));
  assert.equal(byId.get("2026-12-02-morning")?.people, 1);
  assert.equal(byId.get("2026-12-03-morning")?.people, 1);
  assert.equal(byId.get("2026-12-04-morning")?.people, 1);
  assert.equal("people" in byId.get("2026-12-04-lunch")!, false, "characters pool is not a count");
  assert.equal("people" in byId.get("2026-12-05-lunch")!, false, "three-person spec is not a count");
  assert.equal("people" in byId.get("2026-12-06-lunch")!, false, "character vs spec disagreement");
  assert.equal("people" in byId.get("2026-12-07-lunch")!, false, "a named character does not rescue an unusable three-person spec");
});

test("readRunIdentitySpec reads src.json and ignores a missing file", async () => {
  const root = await source([{ id: "2026-12-04-morning", identitySpec: one }]);
  const dir = join(root, "runs", "2026-12-04-morning");
  assert.deepEqual(await readRunIdentitySpec(dir), one);
  const empty = await source([{ id: "2026-12-05-morning" }]);
  assert.equal(await readRunIdentitySpec(join(empty, "runs", "2026-12-05-morning")), undefined);
  const fromConcept = await readRunIdentitySpec("/no-such-dir", { identity_spec: two });
  assert.deepEqual(fromConcept, two);
});

test("an identity_spec that is null in the run's JSON does not hide src.json", async () => {
  const root = await source([{ id: "2026-12-04-morning", identitySpec: one }]);
  const dir = join(root, "runs", "2026-12-04-morning");
  assert.deepEqual(await readRunIdentitySpec(dir, { identity_spec: null }, { identity_spec: null }), one, "null in package/concept/state, spec in src.json");
  assert.deepEqual(await readRunIdentitySpec(dir, { identity_spec: null }, { identity_spec: two }), two, "null in the first object, the next one has it");
  assert.equal(await readRunIdentitySpec("/no-such-dir", { identity_spec: null }), undefined);
});

test("R2-S2 A3c/A3d: source/src.json is read, and a null identity_spec in src.json does not hide it", async () => {
  const root = await source([{ id: "2026-12-04-morning" }, { id: "2026-12-05-morning" }, { id: "2026-12-06-morning" }]);
  const dir = (id: string) => join(root, "runs", id);
  // Only source/src.json has the spec (the run folder keeps a copy of the pinterest source there).
  await mkdir(join(dir("2026-12-04-morning"), "source"), { recursive: true });
  await writeFile(join(dir("2026-12-04-morning"), "source", "src.json"), JSON.stringify({ identity_spec: two }));
  assert.deepEqual(await readRunIdentitySpec(dir("2026-12-04-morning")), two, "source/src.json alone");
  // src.json says null, source/src.json has the spec.
  await mkdir(join(dir("2026-12-05-morning"), "source"), { recursive: true });
  await writeFile(join(dir("2026-12-05-morning"), "src.json"), JSON.stringify({ identity_spec: null }));
  await writeFile(join(dir("2026-12-05-morning"), "source", "src.json"), JSON.stringify({ identity_spec: one }));
  assert.deepEqual(await readRunIdentitySpec(dir("2026-12-05-morning")), one, "null in src.json does not hide source/src.json");
  // src.json has no identity_spec key at all, source/src.json has it.
  await mkdir(join(dir("2026-12-06-morning"), "source"), { recursive: true });
  await writeFile(join(dir("2026-12-06-morning"), "src.json"), JSON.stringify({ note: "x" }));
  await writeFile(join(dir("2026-12-06-morning"), "source", "src.json"), JSON.stringify({ identity_spec: one }));
  assert.deepEqual(await readRunIdentitySpec(dir("2026-12-06-morning")), one);
  // And through the run: people comes from that spec (a two-person spec is 2, which character alone would never say).
  assert.equal((await candidate(root, "2026-12-04-morning")).people, 2);
  assert.equal((await candidate(root, "2026-12-05-morning")).people, 1);
  assert.equal(await readRunIdentitySpec(join(root, "runs", "none"), { identity_spec: null }), undefined);
});

test("S5/S6 through a run: package people null falls to the id table, concept and src.json", async () => {
  const root = await source([
    { id: "2026-11-28-lunch", character: "Juri", people: null },                       // id table says 2; the package null must not hide it
    { id: "2026-12-09-lunch", people: null, conceptPeople: 2 },                        // concept has it
    { id: "2026-12-10-lunch", people: null, framing: null, conceptFraming: "full" },    // framing too: concept wins over the package null
    { id: "2026-12-11-morning", people: null, identitySpec: one },                     // nothing else: src.json spec
  ]);
  assert.equal((await candidate(root, "2026-11-28-lunch")).people, 2);
  assert.equal((await candidate(root, "2026-12-09-lunch")).people, 2);
  const tenth = await candidate(root, "2026-12-10-lunch");
  assert.equal(tenth.framing, "full");
  assert.equal((await candidate(root, "2026-12-11-morning")).people, 1);
  const none = await source([{ id: "2099-01-01-lunch", people: null, framing: null }]);
  const bare = await candidate(none, "2099-01-01-lunch");
  assert.equal(bare.people, null, "nothing has a value: the explicit null stays null");
  assert.equal(bare.framing, null);
});
