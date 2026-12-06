import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The interface is grey. A chromatic colour literal is allowed only in a file the fixture lists, with the exact count and a kind:
//   functional      the colour itself is the information (channels, keep/remove marks): functional-color.css and the histogram
//   user-content    colours the user picks or that are written into exported output (annotations)
//   analysis-overlay  face/pose/mask ink drawn over a photo
//   chroma-key      the key colour a background tool asks the model for
//   app-icon        the update dot drawn into the app and tray icon files by desktop/scripts/make-icons.mjs: the icon's own colour, not interface chrome
// The counter is one script (scripts/ui/count-chroma.py) so the fixture and the test use the same yardstick:
// sRGB channel spread above 2, comments excluded, issue references such as '#123' excluded.
// Enforced both ways: a literal that appears (or a new file) fails, and so does a count that fell without the fixture following.
const ROOT = join(import.meta.dirname, "..");
const FIXTURE = join(ROOT, "tests", "fixtures", "contracts", "chroma-inventory.json");
const KINDS = ["functional", "user-content", "analysis-overlay", "chroma-key", "app-icon"];
type Entry = { count: number; kind: string };

function runCounter(root: string): { counts: Map<string, number>; stdout: string } {
  const out = mkdtempSync(join(tmpdir(), "imggen2-chroma-"));
  try {
    const run = spawnSync("python3", ["-I", join(ROOT, "scripts", "ui", "count-chroma.py"), root, out], { encoding: "utf8" });
    assert.equal(run.status, 0, `count-chroma.py failed: ${run.stderr || run.error?.message}`);
    const rows = readFileSync(join(out, "chroma-inventory.tsv"), "utf8").trim().split("\n").slice(1).filter(Boolean);
    return { stdout: run.stdout, counts: new Map(rows.map((row) => {
      const [file, count] = row.split("\t");
      return [file!, Number(count)] as const;
    })) };
  } finally {
    rmSync(out, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

const countChroma = () => runCounter(ROOT);

describe("chroma enforcement", () => {
  const budget = new Map(Object.entries(JSON.parse(readFileSync(FIXTURE, "utf8")) as Record<string, Entry>));
  const { counts: found, stdout } = countChroma();

  it("every chromatic literal sits in a listed file with exactly the listed count", () => {
    const off: string[] = [];
    for (const file of new Set([...found.keys(), ...budget.keys()])) {
      const have = found.get(file) ?? 0;
      const allowed = budget.get(file)?.count ?? 0;
      if (have !== allowed) off.push(`${file}: ${have} != ${allowed}`);
    }
    assert.deepEqual(off, [], "a colour literal was added or removed; use a grey token or a --fx-* token, or update tests/fixtures/contracts/chroma-inventory.json");
  });

  it("each entry has a known kind, the stylesheets hold only the functional and annotation files, and the desktop tree (pages, lib, main) holds none besides the icon script", () => {
    for (const [file, entry] of budget) assert.ok(KINDS.includes(entry.kind), `${file}: unknown kind ${entry.kind}`);
    const styles = [...budget.keys()].filter((file) => file.startsWith("ui/src/styles/")).sort();
    assert.deepEqual(styles, ["ui/src/styles/canvas-annotations.css", "ui/src/styles/functional-color.css"]);
    assert.deepEqual([...budget.keys()].filter((file) => file.startsWith("desktop/")), ["desktop/scripts/make-icons.mjs"]);
    assert.equal(budget.get("desktop/scripts/make-icons.mjs")?.kind, "app-icon");
    assert.equal(budget.get("ui/src/styles/functional-color.css")?.kind, "functional");
    assert.equal(budget.get("ui/src/index.css"), undefined, "index.css holds no hue: the status colours live in functional-color.css");
  });

  it("the whole tree holds 33 chromatic literals in 9 files", () => {
    assert.equal([...found.values()].reduce((sum, count) => sum + count, 0), 33);
    assert.equal(found.size, 9);
  });

  it("the counter reads every colour form it knows: it leaves nothing it cannot read in the tree", () => {
    assert.match(stdout, /^unsupported_color_fn_occurrences\t0$/m, "a colour function the counter cannot read is in the tree: teach count-chroma.py about it");
  });

  it("the counter sees named colours, lab/lch/hwb/color() and script files, and ignores greys", () => {
    const root = mkdtempSync(join(tmpdir(), "imggen2-chroma-root-"));
    try {
      for (const dir of ["ui/src", "desktop/pages", "desktop/lib"]) mkdirSync(join(root, dir), { recursive: true });
      const put = (file: string, text: string) => writeFileSync(join(root, file), text);
      put("ui/src/named.css", ".a { background: dodgerblue; border: 1px solid white; color: gray; --x: var(--red); }\n/* color: red */\n");
      put("ui/src/inline.tsx", 'const a = { color: "crimson", backgroundColor: "silver" }; const b = <path fill="teal" stroke="black" />; const c = "red"; // color: tomato\n');
      put("ui/src/legacy.mjs", 'el.style.cssText = "color: #00f; border-color: orange; outline: 1px solid gainsboro";\n');
      put("ui/src/spaces.css", ".l { color: lab(50 40 30); background: lch(50 0 0); border-color: hwb(200 10% 10%); outline-color: hwb(0 50% 50%); fill: color(display-p3 1 0 0); stroke: color(srgb 0.5 0.5 0.5); }\n");
      put("ui/src/unreadable.css", ".u { color: color(xyz 0.2 0.3 0.4); }\n");
      put("ui/index.html", '<div style="color: fuchsia"></div>\n');
      put("ui/src/digits.ts", 'const a = "#123"; const b = "#111827"; const c = "#12345678"; const d = "#1234";\n');
      put("desktop/lib/chrome.mjs", 'const win = { backgroundColor: "#141518", symbolColor: "#919191" };\n');
      put("desktop/pages/page.js", 'node.style.background = "linear-gradient(red, blue)"; const kind = "orange";\n');
      const { counts, stdout: out } = runCounter(root);
      assert.deepEqual(Object.fromEntries(counts), {
        "ui/src/named.css": 1, // dodgerblue; white, gray and the var() are not colours here, the comment is skipped
        "ui/src/inline.tsx": 2, // crimson and teal; silver, black, a bare "red" string and the comment are not counted
        "ui/src/legacy.mjs": 2, // #00f and orange inside a style string; gainsboro is grey
        "ui/src/spaces.css": 3, // lab(50 40 30), hwb(200 10% 10%), display-p3 red; lch grey, hwb grey and srgb grey are not counted
        "ui/index.html": 1,
        "ui/src/digits.ts": 2, // '#111827' and '#12345678' are colours; the 3 and 4 digit '#123' and '#1234' are issue references
        "desktop/lib/chrome.mjs": 1, // the desktop tree beyond pages/ is scanned: #141518 counts, the grey does not
        "desktop/pages/page.js": 2, // red and blue in a gradient given to a colour key; the "orange" of a plain constant is not
      }, "unexpected counts");
      assert.match(out, /^unsupported_color_fn_occurrences\t1$/m);
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  it("the generated theme carries no colour literal at all", () => {
    for (const file of ["imggen2.css", "imggen2.js"]) {
      const source = readFileSync(join(ROOT, "ui", "src", "theme", "built", file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
      assert.doesNotMatch(source, /#[0-9a-fA-F]{3,8}\b/, `${file} has a hex colour`);
      assert.doesNotMatch(source, /\b(?:rgba?|hsla?|hwb|oklch|oklab|lch|lab)\(/i, `${file} has a colour function`);
    }
  });
});
