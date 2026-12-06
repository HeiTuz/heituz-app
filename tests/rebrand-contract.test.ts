import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import sharp from "sharp";
import { parse } from "yaml";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const json = (path: string) => JSON.parse(read(path)) as Record<string, any>;

/**
 * Lines of a repository text file, read once per path. Null when the file cannot be read or decoded, or holds a NUL byte (binary):
 * UTF-8 only encodes U+0000 as the byte 0x00, so the byte check skips the same files as decoding first and looking for the character.
 */
const lineCache = new Map<string, string[] | null>();
function textLines(path: string): string[] | null {
  const known = lineCache.get(path);
  if (known !== undefined) return known;
  let lines: string[] | null = null;
  try {
    const bytes = readFileSync(new URL(`../${path}`, import.meta.url));
    if (!bytes.includes(0)) lines = bytes.toString("utf8").split("\n");
  } catch { lines = null; }
  lineCache.set(path, lines);
  return lines;
}

describe("HeiTuz packaging identity", () => {
  it("is a private package with the heituz CLI and no registry or release scripts", () => {
    const pkg = json("package.json");
    assert.equal(pkg.name, "heituz");
    assert.equal(pkg.private, true);
    assert.deepEqual(pkg.bin, { heituz: "bin/imggen2.js" });
    for (const key of ["homepage", "repository", "bugs", "files"]) assert.equal(pkg[key], undefined, key);
    const forbidden = /^(?:prepublishOnly|prepack|postinstall|release(?::.*)?|publish:.*|verify:release.*|build:release)$/;
    assert.deepEqual(Object.keys(pkg.scripts).filter((name) => forbidden.test(name)), []);
    assert.equal(json("desktop/package.json").private, true);
  });

  it("packages as com.heituz.desktop with no publish channel and ships the third-party notices", () => {
    const builder = parse(read("desktop/electron-builder.yml")) as Record<string, any>;
    assert.equal(builder.appId, "com.heituz.desktop");
    assert.equal(builder.productName, "HeiTuz");
    assert.equal(builder.publish, undefined);
    assert.equal(builder.electronUpdaterCompatibility, undefined);
    const resources = (builder.extraResources as Array<{ from: string; to: string }>).map((entry) => entry.to);
    assert.ok(resources.includes("THIRD_PARTY_NOTICES.md"));
    assert.ok(resources.includes("LICENSE"));
  });

  it("keeps the proprietary notice and ships every required licence notice, and nothing else about where code came from", () => {
    assert.match(read("LICENSE"), /^Copyright \(c\) 2026 HeiTuz\. All rights reserved\./);
    const notices = read("THIRD_PARTY_NOTICES.md");
    // MIT asks for the copyright line and the permission notice; each holder's block carries both.
    // The astryx UI runtime and its runtime dependencies (the Meta and FormatJS packages, styleq, lucide with its Feather-derived icons) ship in the UI bundle.
    const holders = ["2026 Jun", "2026 opencodex contributors", "2023 Phosphor Icons", "Meta Platforms, Inc. and affiliates", "2026 Meta Platforms, Inc.", "2023 FormatJS", "Nicolas Gallagher", "2013-present Cole Bemis"];
    const blocks = notices.split("```").filter((part) => part.trimStart().startsWith("MIT License"));
    assert.equal(blocks.length, holders.length);
    for (const holder of holders) {
      const block = blocks.find((part) => part.includes(`Copyright (c) ${holder}\n`));
      assert.ok(block, holder);
      assert.match(block, /Permission is hereby granted, free of charge/);
      assert.match(block, /The above copyright notice and this permission notice shall be included in all/);
      assert.match(block, /THE SOFTWARE IS PROVIDED "AS IS"/);
    }
    // ISC and BSD ask for the same: the copyright line and their own permission text.
    assert.match(notices, /ISC License\n\nCopyright \(c\) 2026 Lucide Icons and Contributors[\s\S]*appear in all copies\./);
    assert.match(notices, /Copyright \(c\) 2023, Oath Inc\.[\s\S]*Redistributions in binary form must reproduce the above/);
    // Apache-2.0 asks for a copy of the licence: the notice names what it covers and the full text ships beside the models.
    assert.match(notices, /MediaPipe Tasks Vision[\s\S]*Apache License, Version 2\.0/);
    assert.match(read("ui/public/retouch/LICENSE-Apache-2.0.txt"), /Apache License\s+Version 2\.0, January 2004/);
    // Where the code came from (source address, baseline commit) is repository record keeping, not a shipped notice.
    assert.doesNotMatch(notices, /https?:\/\//);
    assert.doesNotMatch(notices, /48620f62/);
  });
});

describe("no upstream identifiers outside notices, history, plan and the pinned MPW payload", () => {
  // Built from pieces so this file does not match its own needles. The port needle ignores hex runs such as color tokens.
  const needles = [
    ["lid", "ge"], ["ima", "2-gen"], ["\\.ima", "2"], ["(?<![0-9A-Fa-f])33", "33(?![0-9A-Fa-f])"], ["IMA", "2_"], ["x-ima", "2"], ["com\\.lid", "ge"],
  ].map((parts) => parts.join(""));
  const pattern = new RegExp(needles.join("|"));
  // resources/mpw is a third-party payload (MPW, MIT) pinned by sha256 in lib/mpw/pinned.ts: its files are shipped exactly as released
  // (scripts/sync-mpw.mjs refuses any difference), so a mention of an upstream tool inside its reference text cannot be edited here.
  // ui/src/theme/built/ is written by `astryx theme build`: its decimal line-height numbers can contain the digits of the port needle.
  const allowed = ["THIRD_PARTY_NOTICES.md", "docs/history/", "docs/plan/", "resources/mpw/", "ui/src/theme/built/"];

  it("finds none in tracked text files", () => {
    const files = execFileSync("git", ["ls-files", "-z"], { cwd: new URL("..", import.meta.url), encoding: "utf8" })
      .split("\0").filter(Boolean).filter((file) => !allowed.some((prefix) => file === prefix || file.startsWith(prefix)));
    const hits: string[] = [];
    for (const file of files) {
      textLines(file)?.forEach((line, index) => { if (pattern.test(line)) hits.push(`${file}:${index + 1}`); });
    }
    assert.deepEqual(hits.slice(0, 20), []);
  });
});

describe("no upstream name in any case, and no upstream brand image", () => {
  // Built from pieces so this file does not match itself.
  const name = new RegExp(["ima", "2"].join(""), "i");
  const trackedFiles = () => execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
    { cwd: new URL("..", import.meta.url), encoding: "utf8" }).split("\0")
    .filter((file) => file && existsSync(new URL(`../${file}`, import.meta.url)));
  const exempt = ["THIRD_PARTY_NOTICES.md", "docs/history/", "docs/plan/", "resources/mpw/"];
  // Files that another track owns and that still carry the old name because the name is part of a contract between them.
  // Empty now (the agy artifact prefix, the LAN cookie prefix, the quota source label and the LAN error text are renamed); an entry
  // added here must be removed once its owner renames it, and the check below fails while an entry no longer holds the name.
  const pendingOtherTrack: string[] = [];
  // A baked look table (scripts/mobile-looks/bake-looks.mjs) is one base64 literal; a long base64 run can spell the name by chance.
  const baked = /^export default "[A-Za-z0-9+/=]{200,}";?$/;

  it("finds the name in no tracked text file or path outside notices, history, plan, the pinned MPW payload and the pending list", () => {
    const hits: string[] = [];
    for (const file of trackedFiles()) {
      if (exempt.some((prefix) => file === prefix || file.startsWith(prefix)) || pendingOtherTrack.includes(file)) continue;
      if (name.test(file)) hits.push(file);
      textLines(file)?.forEach((line, index) => { if (name.test(line) && !baked.test(line)) hits.push(`${file}:${index + 1}`); });
    }
    assert.deepEqual(hits.slice(0, 20), []);
  });

  it("keeps the pending list honest: every entry still holds the name", () => {
    const tracked = new Set(trackedFiles());
    for (const file of pendingOtherTrack) {
      assert.ok(tracked.has(file), `${file} is gone: drop it from the pending list`);
      assert.match(read(file), name, `${file} no longer mentions the name: drop it from the pending list`);
    }
  });

  it("holds none of the upstream mark images or its path data", () => {
    // sha256 of the images the upstream project shipped as its brand: the app icon, the loading-screen mark, the touch icon,
    // the vector mark and the tile favicon. Re-adding any of them, under any file name, fails here.
    const upstream = new Set([
      "beab5d390b4c6b09e18eb4339c80be70cdc1da20cc172b2598a5d043ce8bb098",
      "b77a8f69847ec473bb5a43034d01a5708b0857f934fc6f9f9e2eeb914ef969f2",
      "954712e6243d494c77166505af93389e59bb0570dfbcc6fe53e9bdcc17398304",
      "988e78b146911d3b9257d7e79b4ca31a78e132ffaeaf8f760ea9120d85d50623",
      "9e6d387f622cb58f2df2f83a7f1ef992e793804d7732d246d5f29d31111095c9",
      "9816dcbd2c305de35482a0799742b892f4fca0b6e9cb9de829e88cb4ef3eb14e",
    ]);
    const pathData = ["M1514.188 1193", ".438c22.435 17.988"].join("");
    const hits: string[] = [];
    for (const file of trackedFiles()) {
      if (/\.(ts|tsx|mjs|js|svg)$/i.test(file) && !exempt.some((prefix) => file.startsWith(prefix)) && read(file).includes(pathData)) hits.push(file);
      if (!/\.(png|jpe?g|webp|gif|ico|icns|svg)$/i.test(file)) continue;
      if (upstream.has(createHash("sha256").update(readFileSync(new URL(`../${file}`, import.meta.url))).digest("hex"))) hits.push(file);
    }
    assert.deepEqual(hits, []);
  });

  it("derives every brand output from the single source assets/brand/mark.svg", async () => {
    const { brandDrift } = await import("../scripts/sync-brand.mjs");
    assert.deepEqual(await brandDrift(), [], "run: node scripts/sync-brand.mjs");
    const { generateIcons } = await import("../desktop/scripts/make-icons.mjs");
    const dir = mkdtempSync(join(tmpdir(), "imggen2-brand-icons-"));
    try {
      await generateIcons(dir);
      const app = await sharp(join(dir, "icon.png")).metadata();
      assert.deepEqual([app.width, app.height], [1024, 1024]);
      for (const file of ["icon.ico", "tray.png", "tray.ico", "trayTemplate.png", "trayTemplate@2x.png"]) assert.ok(existsSync(join(dir, file)), file);
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
});


describe("the product name is HeiTuz in everything people read", () => {
  // Built from pieces so this file does not match its own needle (the productName assertion above is a path-level fact, listed below).
  const old = new RegExp(["\\bImg", "Gen2\\b"].join(""));
  const exempt = ["docs/plan/", "docs/history/", "resources/mpw/", "references/", ".audit/",
    // Held, not renamed: another session is still measuring the retouch models that read these paths. Comments only; drop the two entries
    // when that work ends.
    "ui/public/retouch/", "ui/src/lib/retouch/"];
  // Files that keep the old capitalised name on purpose, because the code must still recognise what the old build wrote. Not a to-do
  // list: each entry stays while the thing it names exists, and the check below fails once an entry no longer holds the name.
  const intentionalOldName = [
    // the data-folder guard of the local build: it refuses to install over an un-migrated old data folder
    "scripts/release/build-local.sh",
    // the Linux archive name a rollback installs (archives built before the rename are named with the old name)
    "scripts/release/linux/install-desktop.sh",
    // the tests that exercise exactly those two
    "tests/release-build-desktop.test.ts",
    "tests/release-developer.test.ts",
    // the skill subtree is a copy of the public skill: its name history, its old-install clean-up note and the schema title that the MPW mirror pins by hash
    "skill/AGENTS.md",
    "skill/README.md",
    "skill/contracts/v1/imggen2-production-record.schema.json",
  ];
  const trackedFiles = () => execFileSync("git", ["ls-files", "-z"], { cwd: new URL("..", import.meta.url), encoding: "utf8" }).split("\0").filter(Boolean);

  it("finds the old capitalised name in no tracked text file outside the exempt prefixes and the intentional list", () => {
    const hits: string[] = [];
    for (const file of trackedFiles()) {
      if (exempt.some((prefix) => file.startsWith(prefix)) || intentionalOldName.includes(file)) continue;
      textLines(file)?.forEach((line, index) => { if (old.test(line)) hits.push(`${file}:${index + 1}`); });
    }
    assert.deepEqual(hits.slice(0, 20), []);
  });

  it("keeps the intentional list honest: every entry is tracked and still holds the name", () => {
    const tracked = new Set(trackedFiles());
    for (const file of intentionalOldName) {
      assert.ok(tracked.has(file), `${file} is not tracked: drop it from the intentional list`);
      assert.ok(textLines(file)?.some((line) => old.test(line)), `${file} no longer holds the old name: drop it from the intentional list`);
    }
  });
});

describe("the lowercase name people type is heituz", () => {
  // The lowercase old name also stays as an internal key (IMGGEN2_*, x-imggen2-*, the imggen2. namespace, stored ids, file names). This gate
  // looks only at the three forms a person or an agent types: a shell command, an MCP tool name and an MCP server registration.
  const lower = ["imggen", "2"].join("");
  const exempt = ["docs/plan/", "docs/history/", "resources/mpw/", "references/", ".audit/", "ui/public/retouch/", "ui/src/lib/retouch/",
    // the contract history names the tools as they were called at each version, and says so
    "bin/lib/mcpServerTools.ts",
    // its old-install clean-up note tells people to remove the registration made under the old name, so it has to spell that name
    "skill/references/imggen2-desktop-mcp.md"];
  const tools = [...new Set([...(read("bin/lib/mcpServerTools.ts") + read("bin/lib/mcpServerToolsMore.ts")).matchAll(/\bheituz_([a-z]+(?:_[a-z]+)*)/g)].map((match) => match[1]))];
  const commands = [...new Set([
    ...readdirSync(new URL("../bin/commands/", import.meta.url)).filter((name) => name.endsWith(".ts")).map((name) => name.slice(0, -3)),
    ...["serve", "setup", "login", "status", "doctor", "open", "reset", "gen", "video", "show", "session", "workflow", "assets", "presets", "billing", "providers",
      "oauth", "gpt", "grok", "defaults", "tools", "restart", "inflight", "storage", "service", "vectorize", "multimode"],
  ])];
  const forms: Array<[string, RegExp]> = [
    ["MCP tool name", new RegExp(`(?<![A-Za-z0-9_])${lower}_(?:${tools.join("|")})(?![A-Za-z0-9_])`)],
    ["shell command", new RegExp(`(?<![\\w./@:-])${lower} (?:${commands.join("|")})(?![\\w-])`)],
    ["MCP server registration", new RegExp(`(?:mcp_servers|mcpServers)(?:\\.|\\[["'])${lower}|\\bmcp (?:add|get|remove)\\b[^\\n]*\\b${lower}\\b|AGENT_MCP_NAME\\s*=\\s*["']${lower}`)],
  ];

  it("reads the tool and command lists it scans for from the source", () => {
    assert.ok(tools.length >= 26, `found ${tools.length} MCP tool names`);
    assert.ok(tools.includes("status") && tools.includes("workflow_run"));
    assert.ok(commands.includes("mcp") && commands.includes("login"));
  });

  it("finds no shell command, MCP tool name or MCP server registration under the old lowercase name", () => {
    const hits: string[] = [];
    const files = execFileSync("git", ["ls-files", "-z"], { cwd: new URL("..", import.meta.url), encoding: "utf8" }).split("\0").filter(Boolean);
    for (const file of files) {
      if (exempt.some((prefix) => file.startsWith(prefix))) continue;
      textLines(file)?.forEach((line, index) => { for (const [kind, pattern] of forms) if (pattern.test(line)) hits.push(`${kind} ${file}:${index + 1}`); });
    }
    assert.deepEqual(hits.slice(0, 20), []);
  });

  it("registers the MCP server and the CLI as heituz", () => {
    assert.match(read("lib/agentMcp.ts"), /AGENT_MCP_NAME\s*=\s*["']heituz["']/);
    assert.deepEqual(json("package.json").bin, { heituz: "bin/imggen2.js" });
  });
});
