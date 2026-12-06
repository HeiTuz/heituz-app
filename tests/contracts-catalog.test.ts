// WP2 (020): contract catalog SoT — projection regression + catalog invariants.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { AGENT_TOOL_MANIFEST, formatToolManifestForPrompt } from "../lib/agentToolManifest.js";
import { buildCatalog, catalogSummary } from "../lib/contracts/catalog.js";
import { BUILTIN_TOOL_CONTRACTS } from "../lib/contracts/builtins.js";

const manifestSnapshot = JSON.parse(readFileSync("tests/fixtures/contracts/agent-manifest.snapshot.json", "utf8")) as {
  manifest: unknown;
  prompt: string;
};

test("AGENT_TOOL_MANIFEST projection is byte-identical to the pre-migration snapshot", () => {
  assert.deepEqual(JSON.parse(JSON.stringify(AGENT_TOOL_MANIFEST)), manifestSnapshot.manifest);
  assert.equal(formatToolManifestForPrompt(), manifestSnapshot.prompt);
});

test("builtin contracts carry catalog invariants", () => {
  for (const contract of BUILTIN_TOOL_CONTRACTS) {
    assert.equal(contract.namespace, "imggen2");
    assert.equal(contract.trust, "builtin");
    assert.equal(contract.executionOwner, "imggen2-server");
    assert.equal(contract.id, contract.name);
  }
});

test("buildCatalog returns the built-in contracts with unique ids", () => {
  const catalog = buildCatalog();
  assert.equal(catalog.length, BUILTIN_TOOL_CONTRACTS.length);
  assert.equal(new Set(catalog.map((entry) => entry.id)).size, catalog.length);
});

test("catalogSummary reports namespace/availability distribution", () => {
  const summary = catalogSummary(buildCatalog());
  assert.equal(summary.total, BUILTIN_TOOL_CONTRACTS.length);
  assert.deepEqual(Object.keys(summary.namespaces), ["imggen2"]);
  assert.equal(summary.namespaces["imggen2"].byAvailability["callable"], BUILTIN_TOOL_CONTRACTS.length);
});
