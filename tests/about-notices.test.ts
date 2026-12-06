import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import express from "express";
import { NOTICES_FILE, readAboutNotices, splitNoticeSections } from "../lib/aboutNotices.ts";
import { registerAboutRoutes } from "../routes/about.ts";

/** The settings' About section reads the open-source notices the server ships, split at its second-level headings. */

test("sections split at `## ` headings; the introduction belongs to none and fenced `## ` lines stay in the body", () => {
  const sections = splitNoticeSections([
    "# Third-Party Notices", "", "Intro text.", "", "## First", "", "- Licence: MIT", "", "```", "## not a heading", "text", "```", "",
    "## Second", "", "line one", "line two", "",
  ].join("\n"));
  assert.deepEqual(sections.map((s) => s.title), ["First", "Second"]);
  assert.equal(sections[0]!.body, "- Licence: MIT\n\n```\n## not a heading\ntext\n```");
  assert.equal(sections[1]!.body, "line one\nline two", "line breaks stay as written");
});

test("the shipped notices file splits into its real sections", () => {
  const text = readFileSync(NOTICES_FILE, "utf-8");
  const sections = splitNoticeSections(text);
  assert.ok(sections.length >= 2);
  assert.ok(sections.every((s) => s.title.length > 0 && s.body.length > 0));
  // Every heading outside a code fence becomes a section, in file order (the upstream project's own section comes first).
  const headings = text.split("\n").filter((line) => line.startsWith("## ")).map((line) => line.slice(3).trim());
  assert.deepEqual(sections.map((s) => s.title), headings);
});

test("a root without the file answers an empty list, and one with it answers its sections", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "imggen2-about-"));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  assert.deepEqual(await readAboutNotices(root), { available: false, sections: [] });
  writeFileSync(join(root, NOTICES_FILE), "# T\n\n## One\n\nbody\n");
  assert.deepEqual(await readAboutNotices(root), { available: true, sections: [{ title: "One", body: "body" }] });
});

test("GET /api/about/notices serves the server root's file read-only", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "imggen2-about-"));
  writeFileSync(join(root, NOTICES_FILE), "## One\n\nbody\n");
  const app = express();
  registerAboutRoutes(app, { rootDir: root } as never);
  const server = await new Promise<import("node:http").Server>((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  t.after(() => { server.closeAllConnections(); server.close(); rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const answer = await (await fetch(`${base}/api/about/notices`)).json();
  assert.deepEqual(answer, { ok: true, data: { available: true, sections: [{ title: "One", body: "body" }] } });
  assert.equal((await fetch(`${base}/api/about/notices`, { method: "POST" })).status, 404);
});
